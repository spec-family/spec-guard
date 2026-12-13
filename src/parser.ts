/**
 * Markdown directive parser.
 *
 * spec-guard directives are plain HTML comments, which means they are invisible
 * in every Markdown renderer on earth and require no front-matter, no custom
 * fences and no preprocessor:
 *
 *   <!-- @assert-absence target="src/" symbol="LegacyPaymentGateway" -->
 *
 * Two properties matter more than raw speed here:
 *  1. Directives inside code - fenced or indented blocks, code spans, and the
 *     HTML elements whose content is not Markdown - are IGNORED, so a README can
 *     document the syntax without executing it.
 *  2. Anything that looks like a directive but is malformed is reported as an
 *     error rather than silently skipped - a typo must never turn into a
 *     silently-passing invariant.
 *
 * What is code, what is a comment, where the front matter ends and which lines
 * are headings is decided by spec-core's Markdown scanner, copied into
 * `src/vendor` and verified by hash, which every spec-* tool reads documents
 * with. This module keeps what is spec-guard's: the directive grammar, and
 * what a status line means. ADR-0002.
 */

import { locate } from './text.js';
import {
  findClaims,
  findEntry,
  keyName,
  readFrontMatter,
  scanMarkdown,
  titleOf,
  type Block,
  type Claim,
  type FrontMatterBlock,
  type Heading,
  type ListItem,
  type MarkdownScan,
  type TableCell,
} from './vendor/spec-core/markdown/index.js';
import { isSlug } from './vendor/spec-core/records/index.js';
import { lineStarts as documentLineStarts } from './vendor/spec-core/text/lines.js';
import type {
  Directive,
  DirectiveComment,
  DirectiveError,
  DirectiveKind,
  MaskedContext,
  MaskedDirective,
  ParseResult,
  SourceLocation,
  SpecStatus,
  SpecWarning,
  WrittenAttribute,
} from './types.js';

/** Every directive spec-guard understands. */
export const KINDS = new Set<string>([
  'assert-absence',
  'assert-count',
  'assert-present',
  'assert-import-absence',
  'assert-import-count',
  'assert-import-cycle',
  'assert-layers',
  'assert-structure',
]);

/**
 * Which attributes each directive accepts.
 *
 * Exported so a test can assert it entry by entry. It used to be private, and
 * the suite carried a second copy that had fallen five attributes behind - so
 * `comments`, `allow-empty`, `baseline` and `ratchet` could have been dropped
 * from any kind and nothing would have said so.
 */
export const ALLOWED_ATTRIBUTES: Record<DirectiveKind, ReadonlySet<string>> = {
  'assert-absence': new Set([
    'target',
    'symbol',
    'expected',
    'max',
    'glob',
    'exclude',
    'comments',
    'regex',
    'word',
    'ignore-case',
    'allow-empty',
    'baseline',
    'ratchet',
    'reason',
  ]),
  'assert-count': new Set([
    'target',
    'symbol',
    'expected',
    'min',
    'max',
    'glob',
    'exclude',
    'comments',
    'regex',
    'word',
    'ignore-case',
    'allow-empty',
    'reason',
  ]),
  'assert-present': new Set(['file', 'reason']),
  'assert-import-absence': new Set([
    'target',
    'module',
    'exclude',
    'types',
    'expected',
    'max',
    'allow-empty',
    'baseline',
    'ratchet',
    'reason',
  ]),
  'assert-import-count': new Set([
    'target',
    'module',
    'exclude',
    'types',
    'expected',
    'min',
    'max',
    'allow-empty',
    'reason',
  ]),
  // No baseline: a baseline lists files, and a cycle is not a file. Exempting
  // the files of today's cycle would exempt a new one among the same files.
  // `dynamic` only here: import('x') still points a layer the wrong way, but it
  // creates no cycle in the order modules load.
  'assert-import-cycle': new Set(['target', 'exclude', 'types', 'dynamic', 'expected', 'max', 'allow-empty', 'reason']),
  'assert-layers': new Set([
    'target',
    'order',
    'exclude',
    'types',
    'expected',
    'max',
    'allow-empty',
    'baseline',
    'ratchet',
    'reason',
  ]),
  // No `types` or `comments`: a structure rule reads names, never contents.
  'assert-structure': new Set([
    'target',
    'pattern',
    'required',
    'partner',
    'dirs',
    'glob',
    'exclude',
    'expected',
    'max',
    'allow-empty',
    'baseline',
    'ratchet',
    'reason',
  ]),
};

/* --------------------------------------------------------------- the status */

/**
 * Status words that withhold a document's directives from execution.
 *
 * The words that mean "not in force" in Nygard's ADR template and in MADR's
 * between them, plus `draft`, which is the one people actually type, and
 * `archived`, which `spec-brief` writes when it closes a task brief's round -
 * whose directives stated premises and goals that are history once it closes.
 * The list is closed and short on purpose: every word added to it is another
 * way for a document to go dark, and a rule that stops being enforced without
 * anyone deciding so is the failure this tool exists to prevent. Anything else -
 * an unrecognised word, a misspelling, no status at all - stays in force. See
 * ADR-0010 and its amendment. `draft` and `proposed` stand first, the two
 * that may yet come into force: `RETIRING_STATUSES` is the rest.
 */
export const INACTIVE_STATUSES: ReadonlySet<string> = new Set([
  'draft',
  'proposed',
  'rejected',
  'deprecated',
  'superseded',
  'archived',
  'deferred',
]);

/**
 * The withholding words that retire a document, and so win from a later line
 * of its status section: the closed list but its first two, `draft` and
 * `proposed`, which withhold a document that may yet come into force, and a
 * later line that says so does not win (ADR-0010, amended 2026-12-06). Taken
 * from the list, so that no second list of the words stands beside it.
 */
const RETIRING_STATUSES: ReadonlySet<string> = new Set([...INACTIVE_STATUSES].slice(2));

/**
 * The headers that make a table a register of other documents, its rows
 * theirs: a column that names each one, as spec-graph's registers do
 * (`ID_COLUMNS` there). A table written across with one of them is not read.
 */
const IDENTIFIER_HEADERS: ReadonlySet<string> = new Set(['id', 'ids', 'ref', 'reference', 'key', 'no', 'number', '#', 'adr', 'rfc', 'kep', 'oi', 'decision', 'spec', 'specification']);

/** What a table's left cell may name the status by: `Status`, and `State`, which tables of that form write as often. */
const TABLE_STATUS_KEYS: ReadonlySet<string> = new Set(['status', 'state']);

/**
 * The three ways the key is spelled: `**Status**:`, `**Status:**`, `Status:`.
 *
 * Written as alternatives rather than as optional emphasis on either side of
 * the colon, which is what it used to be - and an optional `**` after the colon
 * cannot tell the key's closing marker from the value's opening one, so
 * `Status: **Draft**` reached the report as "Draft**". Here emphasis after the
 * colon is only consumed when it closes emphasis that opened the key. The
 * colon itself is mandatory, which keeps "Status reports are..." from being
 * read as metadata. Leading whitespace in the value is left to `toStatus`,
 * which trims it anyway.
 *
 * The label may open a bullet list item, `* Status: accepted`, as MADR 2
 * writes its metadata: `-`, `*` or `+` and a space or tab, at most three
 * spaces in. Not an ordered item, and not one nested deeper. spec-graph reads
 * it the same way (ADR-0010, amended 2026-12-05).
 */
const STATUS_LABEL_RE = /^[ \t]{0,3}(?:[-*+][ \t]+)?(?:(\*\*|__)status(?:\1[ \t]*:|[ \t]*:\1)|status[ \t]*:)(.*)/i;

/**
 * Turns a status line into a status, or undefined when no word begins it.
 *
 * The value is the first run of letters, so "Accepted (0.3.0)." and
 * "Superseded by ADR-0007" normalise to one word while the line as written
 * survives for the report - a reader shown "superseded" learns much less than
 * one shown what it was superseded by. The letters are English ones: a
 * document may be written in any language, and its status is written in
 * English, so a status in another script begins with no word and keeps its
 * document in force (ADR-0010's amendment of 2026-09-30).
 */
function toStatus(raw: string, source: SpecStatus['source']): SpecStatus | undefined {
  const trimmed = raw.trim();
  const shown = opensListItem(trimmed) ? trimmed.slice(2).trimStart() : trimmed;
  // The word is read through any leading emphasis, so `**Superseded** by
  // ADR-0007` is superseded rather than nothing at all - which is what a rule
  // that required the markers to balance made of it.
  const word = /^[*_]*([a-zA-Z]+)/.exec(withoutStruck(shown));
  if (!word) return undefined;
  // The label loses emphasis only when it wraps the whole line. `**Draft**` is
  // a status written in bold and reads better without the markers; "Superseded
  // by *ADR-0007*" is a sentence with emphasis inside it, and taking one marker
  // off each end would put a half-mangled line in the report.
  const label = unwrapped(shown);
  const value = (word[1] as string).toLowerCase();
  return { value, label, source, active: !INACTIVE_STATUSES.has(value) };
}

/** Whether a value opens with a list marker, `-`, `*` or `+` and a space or tab, which is no part of it. */
function opensListItem(text: string): boolean {
  return (text[0] === '-' || text[0] === '*' || text[0] === '+') && (text[1] === ' ' || text[1] === '\t');
}

/**
 * A value without the struck text that opens it, which is what the status
 * was: `~~Accepted~~ Superseded by ADR-2` is superseded, as spec-graph reads
 * it (ADR-0010, amended 2026-12-06).
 */
function withoutStruck(text: string): string {
  let rest = text;
  while (rest.startsWith('~~')) {
    const close = rest.indexOf('~~', 2);
    // mutation-equivalent next-line ConditionalExpression `close === -1` -> `false`: struck text never closed then loses one "~" and leaves the other first, before which no word begins, as it does unchanged
    // mutation-equivalent next-line UnaryOperator `-1` -> `+1`: indexOf from 2 never answers 1, so this is the comparison that never holds, as above
    if (close === -1) return rest;
    rest = rest.slice(close + 2).trimStart();
  }
  return rest;
}

/** A text without the emphasis that wraps the whole of it, if any does. */
function unwrapped(text: string): string {
  return text.replace(/^(\*{1,2}|_{1,2})(.*)\1$/, '$2');
}

/**
 * What a status that cannot be read is told to become, in its warning's own
 * `hint`: a status is read in English whatever language the document is in.
 */
const UNREADABLE_STATUS_HINT = 'write the status as an English word spec-guard reads, such as accepted or superseded';

/** Why a status written as `text` cannot be read: what the text holds. */
function unreadable(text: string): string {
  return text.trim() === '' ? 'it is empty' : `"${text}" does not begin with a word`;
}

/** A document's status as read, or why the status it declares could not be, and on which line. */
interface StatusReading {
  status?: SpecStatus;
  problem?: { line: number; message: string };
  /** The line of the body the status is written on, readable or not: a section's, a table row's or a label's. */
  line?: number;
}

/**
 * The reading of a status written in the body - a section, a table or a
 * label - on `line`: the status, or a warning there that it cannot be read,
 * which keeps the document in force. `subject` names where it was written.
 */
function decided(status: SpecStatus | undefined, line: number, text: string, subject: string, below: string): StatusReading {
  if (status !== undefined) return { status, line };
  return {
    line,
    problem: {
      line,
      message: `${subject} cannot be read (${unreadable(text)}), so its status is unrecognised and the document stays in force${below}`,
    },
  };
}

/**
 * What front matter's `status` key holds before it is read as a status: the
 * text of a string, or why there is none, on the key's 1-based line.
 */
type Declared = { readonly line: number } & ({ readonly text: string } | { readonly reason: string });

/**
 * The status front matter declares, or undefined when front matter names none.
 *
 * YAML is read by spec-core's reader, which the family's tools share: a quoted
 * value is taken up to its closing quote and a plain one up to a comment, as
 * the one-line reader this replaced did - MADR's own template quotes the
 * status, and `"proposed" # decided at review` is proposed. Quotes and `#` are
 * syntax here and nowhere else. TOML, between `+++` lines, is read for this
 * one key by `tomlStatus`: a string on one line, quoted as TOML quotes it.
 *
 * A `status` key decides, whether or not its value can be read. One the reader
 * refuses - continued onto the next line, text after a closing quote, `: ` in
 * a plain value, a TOML array or table - or one with no word in it declares no
 * status, which leaves the document in force, and says why. It used to be
 * skipped, and then a `## Status` section or a `Status:` line further down was
 * read in its place: `status: "accepted" (2024-05-01)` above a section still
 * saying `Proposed` took an accepted decision out of force. TOML's key was
 * once not read at all, and `status = "accepted"` above the same section was
 * withheld by it.
 *
 * Front matter opened on the first line and never closed decides the same
 * way. Its author wrote front matter, and what it says cannot be read, so the
 * status is unrecognised and the document stays in force; reading the section
 * or the label in its place took `status: accepted` above a section still
 * saying `Proposed` out of force. `unclosedFrontMatter` says so on line 1,
 * which is why no problem is returned here as well.
 */
function fromFrontmatter(scan: MarkdownScan): StatusReading | undefined {
  if (scan.unclosedFrontMatter !== null) return {};
  const block = scan.frontMatter;
  if (block === null) return undefined;
  const declared =
    block.kind === 'toml' ? tomlStatus(block.raw, (offset) => scan.index.positionAt(block.start + offset).line) : yamlStatus(scan, block);
  if (declared === undefined) return undefined;
  let reason: string;
  if ('text' in declared) {
    const status = toStatus(declared.text, 'frontmatter');
    if (status !== undefined) return { status };
    reason = unreadable(declared.text);
  } else {
    reason = declared.reason;
  }
  return {
    problem: {
      line: declared.line,
      message: `the status in front matter cannot be read (${reason}), so its status is unrecognised and the document stays in force; a status written below the front matter is not read in its place`,
    },
  };
}

/**
 * The `status` of YAML front matter, as spec-core's reader reads it, or
 * undefined when it has none. A key of any other name, in any script, is
 * not the status.
 */
function yamlStatus(scan: MarkdownScan, block: FrontMatterBlock): Declared | undefined {
  // The slice decides nothing the whole text would not: the reader stops at
  // the first closing delimiter, which the slice keeps. It spares the reader
  // splitting the body into lines.
  const entry = findEntry(readFrontMatter(scan.text.slice(0, block.bodyStart)), 'status');
  if (entry === undefined) return undefined;
  // The reader counts lines from 0 in the text the scan read, which is the
  // document's own lines after any byte-order mark.
  const line = entry.line + 1;
  const { value } = entry;
  if (value.kind === 'scalar') return { line, text: value.scalar.text };
  return { line, reason: value.kind === 'list' ? 'a list is not a status' : value.reason };
}

/*
 * What ends a line in TOML front matter, as the scanner ends its lines, and
 * then what else ends what is being read. Past the end of the text `charAt`
 * reads the empty string, which each of them includes, so every walk that
 * stops at one of them stops at the end as well.
 */
const TOML_LINE_END = '\n\r';
/** What may follow a value on its line: nothing, or a comment. */
const TOML_VALUE_END = '\n\r#';
/** What ends a number, a boolean or a date: its line, or the array or inline table it is in. */
const TOML_BARE_END = '\n\r#,]}';
const TOML_BARE_KEY = /[A-Za-z0-9_-]/;
/** TOML 1.0's escapes. A later version's `\e` and `\x` are refused, which leaves the document in force. */
const TOML_ESCAPES: Readonly<Record<string, string>> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
const TOML_HEX_DIGITS: Readonly<Record<string, number>> = { u: 4, U: 8 };

/**
 * The top-level `status` of TOML front matter, as TOML reads it, or undefined
 * when it has none. `raw` is the text between the `+++` lines, and `lineAt`
 * turns an offset in it into a line of the document.
 *
 * Only that key is read, and only as a string on one line - `status =
 * "accepted"` or `status = 'accepted'`, with the blanks and the comment TOML
 * allows around it. spec-guard depends on nothing, and a TOML parser would be
 * its first dependency, for one key. The rest of the block is walked rather
 * than read: strings, arrays and inline tables are stepped over to their ends,
 * whatever lines those are on, so that a `status = "draft"` line inside a
 * multi-line string is not taken for the key, nor a `[1, 2]` line inside an
 * array for a table header, which would end the top level early.
 *
 * The key is the document's when it comes before the first table header, or
 * when a header names it; it is compared as the YAML reader compares keys, so
 * `Status` is it. Any other form of it - a multi-line string, an array, a
 * table, a value that is not a string - is why it cannot be read, as a YAML
 * value the reader refuses is. A `status` in a table is the table's, one in an
 * inline table is that table's, and one in a comment is not written. A line
 * this walk cannot follow is passed over to its end, as the YAML reader passes
 * over a line that is not `key: value`.
 */
function tomlStatus(raw: string, lineAt: (offset: number) => number): Declared | undefined {
  let i = 0;
  const peek = (): string => raw.charAt(i);
  const opens = (delimiter: string): boolean => raw.startsWith(delimiter, i);
  const blank = (): void => {
    while (peek() === ' ' || peek() === '\t') i += 1;
  };
  const toLineEnd = (): void => {
    while (!TOML_LINE_END.includes(peek())) i += 1;
  };
  /** Blanks, newlines and comments: what may come between the items of an array or an inline table. */
  const space = (): void => {
    for (;;) {
      blank();
      if (peek() === '#') toLineEnd();
      if (peek() !== '\n' && peek() !== '\r') return;
      i += 1;
    }
  };

  /** A string on one line, basic or literal, from its opening quote: its text, or why it cannot be read. */
  const string = (): { readonly text: string } | { readonly reason: string } => {
    const quote = peek();
    let text = '';
    for (i += 1; ; i += 1) {
      const ch = peek();
      if (TOML_LINE_END.includes(ch)) return { reason: 'the string is never closed on its line' };
      if (ch === quote) {
        i += 1;
        return { text };
      }
      if (ch !== '\\' || quote === "'") {
        text += ch;
        continue;
      }
      const code = raw.charAt(i + 1);
      // A backslash ending the line escapes nothing, and the string runs off it.
      if (TOML_LINE_END.includes(code)) continue;
      i += 1;
      const simple = TOML_ESCAPES[code];
      if (simple !== undefined) {
        text += simple;
        continue;
      }
      const width = TOML_HEX_DIGITS[code] ?? 0;
      const hex = raw.slice(i + 1, i + 1 + width);
      // Every line of the block ends in a terminator, which is not a digit, so
      // an escape cut short is never all digits.
      if (!/^[0-9A-Fa-f]+$/.test(hex)) return { reason: `"\\${code}" is not an escape this reader knows` };
      const point = Number.parseInt(hex, 16);
      if (point > 0x10ffff) return { reason: `"\\${code}${hex}" is not a character` };
      text += String.fromCodePoint(point);
      i += width;
    }
  };

  /** Steps over a multi-line string from its opening delimiter to its closing one, or to the end. */
  const multiline = (delimiter: string): void => {
    const quote = delimiter.charAt(0);
    i += 3;
    while (peek() !== '') {
      if (opens(delimiter)) {
        // Up to two quotes just inside the closing delimiter are the string's,
        // so the string ends where the run of quotes does.
        while (peek() === quote) i += 1;
        return;
      }
      // In a basic string a backslash escapes what follows it, a quote included.
      i += peek() === '\\' && quote === '"' ? 2 : 1;
    }
  };

  /** A key, dotted or not, as its parts, and the blanks after it; undefined where none is written. */
  const key = (): string[] | undefined => {
    const parts: string[] = [];
    for (;;) {
      blank();
      if (peek() === '"' || peek() === "'") {
        const read = string();
        if ('reason' in read) return undefined;
        parts.push(read.text);
      } else {
        const from = i;
        while (TOML_BARE_KEY.test(peek())) i += 1;
        if (i === from) return undefined;
        parts.push(raw.slice(from, i));
      }
      blank();
      if (peek() !== '.') return parts;
      i += 1;
    }
  };

  /** The `=` after a key, and the blanks after it. */
  const equals = (): boolean => {
    if (peek() !== '=') return false;
    i += 1;
    blank();
    return true;
  };

  /** Steps over a value to its end, or to what it cannot follow. */
  const value = (): void => {
    if (opens('"""') || opens("'''")) multiline(raw.slice(i, i + 3));
    else if (peek() === '"' || peek() === "'") string();
    else if (peek() === '[' || peek() === '{') brackets();
    else while (!TOML_BARE_END.includes(peek())) i += 1;
  };

  /** Steps over an array or an inline table from its opening bracket to its closing one, or to what it cannot follow. */
  const brackets = (): void => {
    const table = peek() === '{';
    const close = table ? '}' : ']';
    i += 1;
    for (;;) {
      space();
      if (peek() === close) {
        i += 1;
        return;
      }
      if (table && (key() === undefined || !equals())) return;
      value();
      space();
      if (peek() === ',') i += 1;
      else if (peek() !== close) return;
    }
  };

  const isStatus = (part: string): boolean => keyName(part) === 'status';

  /** The value of the top-level `status` key, from just past the key. */
  const status = (parts: readonly string[], at: number): Declared => {
    const line = lineAt(at);
    const cannot = (reason: string): Declared => ({ line, reason });
    if (parts.length > 1) return cannot('a table is not a status');
    if (!equals()) return cannot('"=" does not follow the key');
    if (opens('"""') || opens("'''")) return cannot('a multi-line string is not read; write it as "..." on one line');
    const ch = peek();
    if (ch === '[') return cannot('an array is not a status');
    if (ch === '{') return cannot('a table is not a status');
    if (TOML_VALUE_END.includes(ch)) return cannot('it is empty');
    if (ch !== '"' && ch !== "'") return cannot('it is not a string; quote it');
    const read = string();
    if ('reason' in read) return cannot(read.reason);
    blank();
    return TOML_VALUE_END.includes(peek()) ? { line, text: read.text } : cannot('text follows a closing quote');
  };

  let root = true;
  // The first read of every call, and it reads the character's length: a
  // `peek` that read nothing fails here, where each walk below, which stops
  // only at a character it knows or at the empty string, would go on for ever.
  while (peek().length !== 0) {
    blank();
    const at = i;
    if (peek() === '[') {
      const array = opens('[[');
      i += array ? 2 : 1;
      const header = key();
      if (header !== undefined && isStatus(header[0] as string)) {
        return { line: lineAt(at), reason: array ? 'an array of tables is not a status' : 'a table is not a status' };
      }
      root = false;
    } else {
      // A blank line or a comment holds no key, so it is passed over as a
      // line that cannot be followed is.
      const parts = key();
      if (parts !== undefined && root && isStatus(parts[0] as string)) return status(parts, at);
      if (parts !== undefined && equals()) value();
    }
    toLineEnd();
    i += 1;
  }
  return undefined;
}

/** What a status in the body that cannot be read says of the spellings ranked below it. */
const NOT_READ_BELOW = '; a status written elsewhere in the document is not read in its place';

/**
 * A `## Status` section, whose value is its first line of prose, or a later
 * line that retires the document, or, in a section of a list alone, its last
 * entry that begins with a word.
 *
 * The section is a heading the scanner reads - ATX or setext, at any level, and
 * never one inside code or a comment, which is where a template keeps a
 * `## Status` it has not filled in. Its text is compared whole, so `## Status
 * of the migration` is a section about something else.
 *
 * A status section is often a history. adr-tools writes `Accepted`, and
 * `Superseded by [2. Two](0002-two.md)` below it when a later decision
 * replaces this one; a list writes `- Proposed`, `- Accepted`. So a later
 * paragraph or list entry that opens with a word retiring the document is
 * its status, and a first line that already retires it is kept; `draft` and
 * `proposed` do not win from a later line, and a line that only continues a
 * paragraph or an entry is not read for one. A section of a list alone is
 * read to its end, as histories are written oldest first: the last entry
 * that begins with a word is the status. A word spec-guard does not know
 * keeps the document in force there as anywhere, where spec-graph passes
 * over an entry whose word it does not know (ADR-0010, amended 2026-12-06).
 *
 * A section that is there decides, as front matter's key does: one whose value
 * cannot be read - nothing under it before the next heading, or a line that
 * begins with no word - keeps the document in force, says so on that line, and
 * the label is not read in its place. It used to be: `## Status` over
 * `2024-05-01: accepted` handed over to a `Status: draft` line in the preamble,
 * and a status that cannot be read withheld a document by accident.
 *
 * Its lines are read with code and comments masked, as the label's are and
 * as spec-graph reads all three: a template's hint in a comment above the
 * value made a status that could not be read, under which a reader saw
 * "Superseded", and a section that holds only a comment is empty (ADR-0010,
 * amended 2026-11-11).
 */
function fromHeading(scan: MarkdownScan): StatusReading | undefined {
  const at = scan.headings.findIndex((candidate) => candidate.text.toLowerCase() === 'status');
  if (at === -1) return undefined;
  const heading = scan.headings[at] as Heading;
  const next = scan.headings[at + 1];
  const subject = `the status under the heading "${heading.text}"`;
  const view = scan.masks.structure;
  const read = (reading: { line: number; text: string }): StatusReading =>
    decided(toStatus(reading.text, 'heading'), reading.line, reading.text, subject, NOT_READ_BELOW);
  let first: { line: number; text: string } | undefined;
  let last: { line: number; text: string } | undefined;
  // Whether every line that opens a paragraph is a list entry.
  let onlyList = true;
  let fresh = true;
  for (const line of scan.lines.slice(heading.endLine, next === undefined ? undefined : next.line - 1)) {
    const text = view.slice(line.start, line.end).trim();
    if (text.length === 0) {
      fresh = true;
      continue;
    }
    const entry = opensListItem(text);
    const opens = fresh || entry;
    if (!entry && fresh) onlyList = false;
    fresh = false;
    // Stryker disable next-line StringLiteral: only the word is read here, which the source does not decide
    const status = toStatus(text, 'heading');
    const reading = { line: line.line, text };
    if (entry && status !== undefined) last = reading;
    const retires = opens && status !== undefined && RETIRING_STATUSES.has(status.value);
    // A first line that retires the document says what any later one could.
    if (retires) return read(reading);
    first ??= reading;
  }
  const settled = onlyList && last !== undefined ? last : first;
  return settled === undefined ? decided(undefined, heading.line, '', subject, NOT_READ_BELOW) : read(settled);
}

/**
 * The line the document's preamble ends before: that of its first heading of
 * level two or deeper, or past the last line. A heading the scanner reads, so
 * a `##` shown in code or kept in a comment does not end the preamble early.
 */
function preambleEnd(scan: MarkdownScan): number {
  return scan.headings.find((heading) => heading.level >= 2)?.line ?? Number.POSITIVE_INFINITY;
}

/**
 * A table in the preamble that names the status: of two columns, one of whose
 * rows - the header row among them - names it in its left cell and gives it
 * in its right, `| Status | Accepted |`; or written across, one row under a
 * header one of whose cells names it and whose others are names of their
 * own, `| Status | Date |` over `| Superseded | 2024-01-01 |`. A header that
 * names other documents, `| ADR | Status |`, makes a register, which is not
 * read.
 *
 * It ranks where a `## Status` section does, after one, before the label:
 * front matter still decides first. The preamble, and two columns or one
 * row, are what make it this document's status. A table of more columns and
 * more rows, or one further down, is a register of other documents or a
 * legend of what each word means, whose status column is theirs; neither is
 * read, whatever it holds. A key is compared whole, without the emphasis that
 * wraps it and in any case, so `**Status**` names the status and `Status of
 * the migration` does not; a value is read with code and comments masked, as
 * a section's line is. The first table that names it decides, readable or
 * not, as a section does.
 *
 * Two columns with the key at the left and one row read both ways. The
 * header row read as a key and its value, as before, decides, unless only
 * the row under the key withholds the document: spec-graph reads a table
 * across with any number of columns, and spec-guard takes out of force only
 * what spec-graph retires (ADR-0010, amended 2026-12-06).
 */
function fromTable(scan: MarkdownScan): StatusReading | undefined {
  const end = preambleEnd(scan);
  const view = scan.masks.structure;
  const textOf = (cell: TableCell | undefined): string => (cell === undefined ? '' : view.slice(cell.start, cell.end).trim());
  const names = (cell: TableCell): boolean => TABLE_STATUS_KEYS.has(unwrapped(cell.text).toLowerCase());
  // Stryker disable next-line StringLiteral: only whether it is in force is read, which the source does not decide
  const withholds = (text: string): boolean => toStatus(text, 'table')?.active === false;
  // `<` and `<=` read alike: the scanner makes no row of a heading's line, so
  // no table starts on the one that ends the preamble.
  for (const table of scan.tables.filter((candidate) => candidate.line < end)) {
    const keyAt = table.headers.findIndex(names);
    const row = table.rows.length === 1 ? table.rows[0] : undefined;
    // Every header a name of its own: not empty, as a header over keys and
    // values can be, and not one that names other documents. The key is one.
    const named = (cell: TableCell): boolean => cell.text.length > 0 && !IDENTIFIER_HEADERS.has(unwrapped(cell.text).toLowerCase());
    const across = keyAt === -1 || row === undefined || !table.headers.every(named) ? undefined : { text: textOf(row.cells[keyAt]), line: row.line };
    let reading = across;
    if (table.headers.length === 2 && !(keyAt === 1 && across !== undefined)) {
      // Every row has a cell: the scanner ends a table at a line with none.
      const keyed = [{ cells: table.headers, line: table.line }, ...table.rows].find((candidate) => names(candidate.cells[0]!));
      if (keyed === undefined) continue;
      const value = { text: textOf(keyed.cells[1]), line: keyed.line };
      reading = across !== undefined && !withholds(value.text) && withholds(across.text) ? across : value;
    }
    if (reading !== undefined) return decided(toStatus(reading.text, 'table'), reading.line, reading.text, 'the status in the table', NOT_READ_BELOW);
  }
  return undefined;
}

/**
 * A `**Status:** accepted` line in the document's preamble.
 *
 * Bounded to the preamble - everything before the first heading of level two
 * or deeper - because this form is a line of prose with a colon in it, and a
 * tool that accepts one anywhere in a long document will eventually find one in
 * a sentence. The first such line decides, and one whose value cannot be read
 * says so, as a section does.
 *
 * Read with comments masked, as a reader sees the preamble. With them kept, a
 * `Status: Superseded` line in a template's multi-line comment withdrew the
 * document it sits in, and `Status: <!-- draft, accepted --> Accepted` began
 * with no word. spec-graph reads the label so (its #132): one reading for the
 * family (ADR-0010, amended 2026-11-08).
 */
function fromLabel(scan: MarkdownScan): StatusReading | undefined {
  const view = scan.masks.structure;
  for (const line of scan.lines.slice(0, preambleEnd(scan) - 1)) {
    const found = STATUS_LABEL_RE.exec(view.slice(line.start, line.end));
    if (found) return decided(toStatus(found[2] as string, 'label'), line.line, (found[2] as string).trim(), 'the status label', '');
  }
  return undefined;
}

/**
 * The lifecycle status a Markdown document declares about itself.
 *
 * Four spellings are recognised because four are in use, including two in
 * this repository's own ADRs: front-matter (MADR's YAML, or TOML between `+++`
 * lines), a `## Status` section (Nygard), a table of two columns in the
 * preamble, and a bold `**Status:**` label; each with the key and the word in
 * English. Front-matter wins when it has a status key, readable or not, and
 * when it never closes - it is machine-readable metadata rather than a
 * convention read out of prose, and front matter that cannot be read is no
 * licence to read the prose instead. Then the section, the table and the
 * label, the first of them that is there deciding, readable or not.
 *
 * The section, the table and the label are read with code and comments
 * masked, so a document that documents this syntax inside a fence - this
 * project's README does - is not read as declaring a status, and a
 * template's hint in a comment is no part of one.
 */
export function parseStatus(source: string): SpecStatus | undefined {
  return statusOf(scanMarkdown(source)).status;
}

function statusOf(scan: MarkdownScan): StatusReading {
  return fromFrontmatter(scan) ?? fromHeading(scan) ?? fromTable(scan) ?? fromLabel(scan) ?? {};
}

/**
 * The document's title: its first level-one heading, ATX or setext, as the
 * scanner reads it.
 *
 * Read so that a rule can be shown with the decision it belongs to - "ADR-0011:
 * Layering constraints and import cycles" says more to someone about to edit a
 * file than `docs/adr/0011-layers-and-cycles.md` does. Front matter, code and
 * comments are not read, for the same reasons as the status: a README that
 * shows an example ADR inside a fence, or a template that keeps its heading in
 * a comment, has not titled itself with it. A first level-one heading with no
 * text is no title.
 */
export function parseTitle(source: string): string | undefined {
  return titleIn(scanMarkdown(source));
}

/**
 * The `id` a document's front matter declares, where it is one value, or
 * null: what names a record whose stem reads as a number (ADR-0017, amended
 * 2026-12-13). A list, or an `id` written anywhere but the front matter, is
 * none.
 */
export function parseDeclaredId(source: string): string | null {
  const entry = findEntry(readFrontMatter(source), 'id');
  return entry?.value.kind === 'scalar' ? entry.value.scalar.text : null;
}

/** A heading that names a record: its name, its 1-based line, and its section's status. */
export interface NamedHeading {
  name: string;
  line: number;
  status?: SpecStatus;
}

/**
 * Each ATX heading of `level` whose whole text is a record's name, outside
 * code, with its section's status: the lines after the heading up to the next
 * heading of any level, so a status is never read from a subsection, and the
 * section is read without its heading, which would end the preamble a status
 * is read in (ADR-0017, amended 2026-12-13).
 */
export function parseNamedHeadings(source: string, level: number): NamedHeading[] {
  const scan = scanMarkdown(source);
  const found: NamedHeading[] = [];
  scan.headings.forEach((heading, at) => {
    if (heading.form !== 'atx' || heading.level !== level || !isSlug(heading.text)) return;
    const next = scan.headings[at + 1];
    // mutation-equivalent next-line ConditionalExpression `next === undefined` -> `true`: a status is read before the first heading of the text, the next one; read to the end, a section gives the same status, more slowly
    const body = source.slice(heading.end, next === undefined ? source.length : scan.index.lineStart(next.line));
    // Behind a line of its own, a body that opens with `---` is a thematic
    // break, as it is in the document, and no front matter.
    found.push({ name: heading.text, line: heading.line, status: parseStatus(`\n${body}`) });
  });
  return found;
}

/** The destination of each link in a text, as written, and where the link starts. */
export function parseLinkTargets(text: string): Array<{ start: number; target: string }> {
  return scanMarkdown(text).links.map(({ start, target }) => ({ start, target }));
}

function titleIn(scan: MarkdownScan): string | undefined {
  const title = titleOf(scan)?.text;
  return title === '' ? undefined : title;
}

/**
 * A code fence or raw-text HTML block that is never closed and runs to the end
 * of the document, with something in it after its opening line.
 *
 * CommonMark reads one so, and so does the scanner: every line after it is
 * code, and a directive there does not run. That is a document whose rules
 * stop at a typo, and nothing else says so - a run over it is as green as one
 * over a document that states no more rules. One closed by the end of its
 * block quote hides nothing past the quote, and one on the last line hides
 * nothing at all.
 */
function unclosedBlocks(scan: MarkdownScan): Array<{ line: number; message: string }> {
  const found: Array<{ line: number; message: string }> = [];
  for (const block of scan.blocks) {
    // An indented block is always closed: it ends where the indentation does.
    if (block.closed || scan.text.slice(block.end).trim() !== '') continue;
    if (scan.lines.slice(block.line, block.endLine).every((line) => line.blank)) continue;
    const opener = scan.lines[block.line - 1]!.content.trim();
    const what =
      block.kind === 'fenced'
        ? `the code fence ${opener} opened here is never closed`
        : `the <${block.tag}> block opened here is never closed`;
    found.push({
      line: block.line,
      message: `${what}, so lines ${block.line} to ${block.endLine}, the rest of the document, are read as code, and no directive in them runs`,
    });
  }
  return found;
}

/**
 * Front matter opened on the first line and never closed, with something
 * after its opening line.
 *
 * The scanner reads it as CommonMark does: the first line is a thematic break
 * and every line after it Markdown, so none of it is front matter, and a
 * directive under the opening line runs. Its status is read as a front-matter
 * status that cannot be read is (ADR-0010): unrecognised, with the document
 * in force and neither the section nor the label read in its place. The
 * report says so on that line, in the words the unreadable status is given,
 * since both leave a document in force that its prose may say is not. One
 * with nothing after its opening line has nothing in it to lose.
 */
function unclosedFrontMatter(scan: MarkdownScan): Array<{ line: number; message: string }> {
  const open = scan.unclosedFrontMatter;
  if (open === null || scan.lines.slice(open.line).every((line) => line.blank)) return [];
  const delimiter = open.kind === 'yaml' ? '---' : '+++';
  return [
    {
      line: open.line,
      message: `the front matter opened here with ${delimiter} is never closed, so none of it is read as front matter, its status is unrecognised and the document stays in force; a status written below the front matter is not read in its place; close it with ${delimiter} on a line of its own`,
    },
  ];
}

const DIRECTIVE_RE = /<!--\s*@([a-zA-Z][\w-]*)([\s\S]*?)-->/g;
/** The opening of a directive, `<!-- @kind`, wherever it is written. */
const DIRECTIVE_SHAPE_RE = /<!--\s*@([a-zA-Z][\w-]*)/g;
const ATTRIBUTE_RE =
  /([a-zA-Z][\w-]*)(?:\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s"'=<>`]+)))?/g;

export interface ParseContext {
  /** Absolute path of the spec file. */
  file: string;
  /** Display path, relative to root, forward slashes. */
  relativeFile: string;
}

/**
 * The source with its code blanked and its comments kept, offset for offset:
 * the scanner's directives mask, behind the byte-order mark it took off. A
 * match at an offset of this is at that offset of the source, so a directive
 * is reported on the line and in the column a person finds it.
 */
function directivesView(source: string, scan: MarkdownScan): string {
  return source.slice(0, scan.bom) + scan.masks.directives;
}

/**
 * Blanks out what is not read for directives - fenced and indented code, code
 * spans, `<script>`, `<pre>`, `<style>` and `<textarea>` blocks, and front
 * matter - preserving every offset and line terminator, so that reported
 * line/column numbers stay exact. Comments are kept: a directive is one.
 *
 * spec-core's scanner decides all of it, in one pass, by CommonMark's rules for
 * what is code and what is a comment: whichever of a code span and a comment
 * opens first wins, and a code span ends with its paragraph. ADR-0002.
 */
export function maskCode(source: string): string {
  return directivesView(source, scanMarkdown(source));
}

/**
 * Undoes the escapes a quoted value needs: `\"`, `\'` and `\\`.
 *
 * Every other backslash is kept. Until 0.10.2 any backslash escaped the next
 * character, so `symbol="\bTODO\b" regex="true"` searched for `bTODOb` and
 * found nothing - a rule that passed because its pattern had been rewritten
 * under it - and `exclude="src\gen"` excluded `srcgen`.
 */
function unescape(value: string): string {
  return value.replace(/\\(["'\\])/g, '$1');
}

/** The attributes of a directive's body as written, in order, a repeated one each time. */
export function writtenAttributes(input: string): WrittenAttribute[] {
  const written: WrittenAttribute[] = [];
  for (const match of input.matchAll(ATTRIBUTE_RE)) {
    const name = match[1]!.toLowerCase();
    if (match[2] !== undefined) written.push({ name, value: unescape(match[2]), quoting: 'double' });
    else if (match[3] !== undefined) written.push({ name, value: unescape(match[3]), quoting: 'single' });
    else if (match[4] !== undefined) written.push({ name, value: unescape(match[4]), quoting: 'unquoted' });
    else written.push({ name, value: 'true', quoting: 'bare' });
  }
  return written;
}

const SPACE_RE = /\s+/y;
const NAME_RE = /[A-Za-z][\w-]*/y;

/** The text at `at`, up to the next space, for a message to quote. */
function wordAt(body: string, at: number): string {
  return body.slice(at).split(/\s/, 1)[0]!;
}

/**
 * What the strict grammar refuses in a directive, as a clause, or undefined
 * for a directive it reads. ADR-0021.
 *
 * An allowlist: a lowercase kind, then each attribute after a space as
 * `name="value"`, the name lowercase and written once, the value without
 * a `"` or a backslash, then only space. Whatever the lenient grammar would
 * skip, guess or undo is a refusal here, since each is a place where a rule
 * can be read otherwise than it was written. Which names a kind takes is the
 * lenient grammar's question too, and answered there.
 */
/**
 * What follows the first backslash in a value that the lenient grammar would
 * undo, or undefined: one before a quote, a backslash or the end of the value,
 * where it would escape the closing quote. Every other backslash both grammars
 * keep as it is written, so a value strict accepts has one reading under
 * either, and a parse need not know the grammar (ADR-0021).
 */
function escapeIn(value: string): string | undefined {
  for (let at = value.indexOf('\\'); at !== -1; at = value.indexOf('\\', at + 1)) {
    const next = value[at + 1];
    if (next === undefined) return 'its closing quote';
    if (next === '\\') return 'a backslash';
    if (next === '"') return 'a double quote';
    if (next === "'") return 'a single quote';
  }
  return undefined;
}

export function strictProblem(kind: string, body: string): string | undefined {
  if (kind !== kind.toLowerCase()) return `the kind "@${kind}" is not in lowercase: write "@${kind.toLowerCase()}"`;
  const seen = new Set<string>();
  let at = 0;
  for (;;) {
    SPACE_RE.lastIndex = at;
    const spaced = SPACE_RE.test(body);
    if (spaced) at = SPACE_RE.lastIndex;
    if (at === body.length) return undefined;
    if (body.startsWith('<!--', at)) return 'it is never closed before the next comment opens: close it with -->';
    NAME_RE.lastIndex = at;
    const named = NAME_RE.exec(body);
    if (named === null) return `"${wordAt(body, at)}" stands where only name="value" may: remove it`;
    if (!spaced) return `"${wordAt(body, at)}" follows what is before it with no space: put one between`;
    const name = named[0];
    at = NAME_RE.lastIndex;
    if (name !== name.toLowerCase()) return `the attribute "${name}" is not in lowercase: write "${name.toLowerCase()}"`;
    if (seen.has(name)) return `"${name}" is written twice: write it once`;
    seen.add(name);
    if (body[at] !== '=') {
      return /^\s*=/.test(body.slice(at))
        ? `"${name}" has space around its "=": write ${name}="..."`
        : `"${name}" has no value: write ${name}="true"`;
    }
    at += 1;
    const quote = body[at];
    if (quote !== '"' && quote !== "'") return `the value of "${name}" is not quoted: write ${name}="..."`;
    const close = body.indexOf(quote, at + 1);
    if (close === -1) return `the value of "${name}" is never closed with ${quote}`;
    // Stryker disable next-line ArithmeticOperator: the value read from the "=" before it changes neither check below: a single-quoted value is read for a double quote, which "='" holds none of, and each backslash for the character after it, and the two hold no backslash
    const value = body.slice(at + 1, close);
    // One quoting for each value: double, and single only for a value that
    // holds a double quote, which then holds no single one.
    if (quote === "'" && !value.includes('"')) return `the value of "${name}" is in single quotes, which only a value holding " takes: write ${name}="..."`;
    const escape = escapeIn(value);
    if (escape !== undefined) return `the value of "${name}" has a backslash before ${escape}, which the lenient grammar reads as an escape: write the value without it, or leave the strict grammar`;
    at = close + 1;
  }
}

/** Parses `name="value"` pairs; bare `name` is shorthand for `name="true"`. */
export function parseAttributes(input: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  ATTRIBUTE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTRIBUTE_RE.exec(input)) !== null) {
    const name = (match[1] as string).toLowerCase();
    const raw = match[2] ?? match[3] ?? match[4];
    attributes[name] = raw === undefined ? 'true' : unescape(raw);
  }
  return attributes;
}

/** Extracts every spec-guard directive from a Markdown source string. */
export function parseDirectives(source: string, context: ParseContext): ParseResult {
  return directivesOf(source, scanMarkdown(source), context);
}

/** A whole document: its directives, its status and its title. */
export interface ParsedDocument extends ParseResult {
  title?: string;
}

/**
 * Everything a spec document declares, read with one scan.
 *
 * `parseDirectives` and `parseTitle` each scan the source, and scanning is most
 * of what reading a spec costs; a caller that wants both should not pay twice.
 */
export function parseDocument(source: string, context: ParseContext): ParsedDocument {
  const scan = scanMarkdown(source);
  const parsed = directivesOf(source, scan, context);
  const title = titleIn(scan);
  return title === undefined ? parsed : { ...parsed, title };
}

function directivesOf(source: string, scan: MarkdownScan, context: ParseContext): ParseResult {
  const directives: Directive[] = [];
  const errors: DirectiveError[] = [];
  // Lines as spec-core counts them, at `\n`, `\r\n` and a lone `\r`, which
  // is how the scanner reads the document. Counted by `\n` alone, every
  // directive of a file whose lines end in a lone `\r` was reported on line 1
  // (round 29); a file of `\n` or `\r\n` is counted as it was.
  const starts = documentLineStarts(source);
  const masked = directivesView(source, scan);
  const comments: Array<DirectiveComment & { at: number }> = [];
  let end = 0;

  DIRECTIVE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DIRECTIVE_RE.exec(masked)) !== null) {
    const kind = (match[1] as string).toLowerCase();
    const body = match[2] as string;
    const raw = source.slice(match.index, match.index + match[0].length);
    end = DIRECTIVE_RE.lastIndex;
    const position = locate(starts, match.index);
    const location: SourceLocation = {
      file: context.file,
      relativeFile: context.relativeFile,
      line: position.line,
      column: position.column,
    };
    if (kind.startsWith('assert')) {
      const problem = strictProblem(match[1]!, body);
      // Stryker disable next-line ConditionalExpression: a comment whose strict is undefined is read as one with none (grammar.ts, `comment.strict ??`)
      comments.push({ at: match.index, location, kind, attributes: writtenAttributes(body), raw, ...(problem === undefined ? {} : { strict: problem }) });
    } else if (kind.startsWith('spec-') && body.includes('<!--')) {
      // Another tool's comment: its attributes are its own, and only its shape is read here.
      comments.push({ at: match.index, location, kind, attributes: [], raw, strict: 'it is never closed before the next comment opens: close it with -->' });
    }

    if (!KINDS.has(kind)) {
      // Only complain about things that clearly meant to be a directive.
      if (kind.startsWith('assert')) {
        errors.push({
          location,
          raw,
          message: `Unknown directive "@${kind}". Expected one of: ${[...KINDS].map((k) => `@${k}`).join(', ')}.`,
        });
      }
      continue;
    }

    const attributes = parseAttributes(body);
    const allowed = ALLOWED_ATTRIBUTES[kind as DirectiveKind];
    const unknown = Object.keys(attributes).filter((name) => !allowed.has(name));
    if (unknown.length > 0) {
      errors.push({
        location,
        raw,
        message: `Unknown attribute${unknown.length > 1 ? 's' : ''} ${unknown
          .map((name) => `"${name}"`)
          .join(', ')} on @${kind}. Allowed: ${[...allowed].join(', ')}.`,
      });
      continue;
    }

    directives.push({ kind: kind as DirectiveKind, attributes, location, raw });
  }

  const { status, problem } = statusOf(scan);
  const at = (line: number): SourceLocation => ({ file: context.file, relativeFile: context.relativeFile, line, column: 1 });
  const warnings: SpecWarning[] = [
    ...unclosedFrontMatter(scan).map(({ line, message }) => ({ location: at(line), kind: 'unclosed-front-matter', message } satisfies SpecWarning)),
    ...(problem === undefined ? [] : [{ location: at(problem.line), kind: 'unreadable-status', message: problem.message, hint: UNREADABLE_STATUS_HINT } satisfies SpecWarning]),
    ...unclosedBlocks(scan).map(({ line, message }) => ({ location: at(line), kind: 'unclosed-block', message } satisfies SpecWarning)),
  ];
  const unclosed = unclosedDirective(source, masked, end, starts, context);
  if (unclosed !== undefined) comments.push(unclosed);
  const hidden = maskedDirectives(source, masked, scan, starts, context);
  for (const one of hidden) comments.push(hiddenComment(source, one));
  comments.sort((a, b) => a.at - b.at);
  return {
    directives,
    errors,
    ...(comments.length === 0 ? {} : { comments: comments.map(({ at: _at, ...comment }) => comment) }),
    ...(status === undefined ? {} : { status }),
    ...(warnings.length === 0 ? {} : { warnings }),
    ...(hidden.length === 0 ? {} : { masked: hidden.map(({ at: _at, ...one }) => one) }),
  };
}

/**
 * Every directive-shaped comment the masked copy blanked: `<!--`, an `@`, and
 * a kind that begins with `assert`, as the parser's own test of what "clearly
 * meant to be a directive" is.
 *
 * Found in the source as written, where the parser reads the masked copy, and
 * kept when its `<!--` is blanked there. A kind is read in any case, as the
 * parser reads one.
 *
 * One search finds them all, and a document with no `<!-- @` in it costs no
 * more than that. A search for `@assert` used to come first, to spare the
 * documents without one; it could decide nothing this one does not, and it
 * saved nothing measurable (ADR-0002).
 */
function maskedDirectives(source: string, view: string, scan: MarkdownScan, starts: readonly number[], context: ParseContext): Array<MaskedDirective & { at: number }> {
  const found: Array<MaskedDirective & { at: number }> = [];
  for (const match of source.matchAll(DIRECTIVE_SHAPE_RE)) {
    if (view.startsWith('<!--', match.index) || !(match[1] as string).toLowerCase().startsWith('assert')) continue;
    const { line, column } = locate(starts, match.index);
    found.push({ at: match.index, location: { file: context.file, relativeFile: context.relativeFile, line, column }, inside: maskedBy(scan, match.index - scan.bom) });
  }
  return found;
}

/** Why no grammar reads a directive-shaped comment with no `-->` after it. */
export const NEVER_CLOSED = 'never closed';

const SHAPE_AT_RE = new RegExp(DIRECTIVE_SHAPE_RE.source);

/** A directive-shaped comment in code, as written: documentation, which no grammar reads or refuses. */
function hiddenComment(source: string, hidden: MaskedDirective & { at: number }): DirectiveComment & { at: number } {
  const sticky = new RegExp(DIRECTIVE_RE.source, 'y');
  sticky.lastIndex = hidden.at;
  const match = sticky.exec(source);
  return {
    at: hidden.at,
    location: hidden.location,
    kind: SHAPE_AT_RE.exec(source.slice(hidden.at))![1]!.toLowerCase(),
    attributes: match === null ? [] : writtenAttributes(match[2] as string),
    raw: match === null ? firstLine(source, hidden.at) : match[0],
    notRead: `inside ${hidden.inside}`,
  };
}

/** The text from `at` to the end of its line, at `\n` or a lone `\r` as the scanner counts lines. */
function firstLine(source: string, at: number): string {
  const rest = source.slice(at);
  const ends = [rest.indexOf('\n'), rest.indexOf('\r')].filter((end) => end !== -1);
  // With no end, Math.min() is Infinity, and the slice is the whole of the rest.
  return rest.slice(0, Math.min(...ends));
}

/**
 * A directive-shaped comment after the last one that closes, which therefore
 * never does: `<!-- @assert-...` or another tool's `<!-- @spec-...` with no
 * `-->` after it. One that a later comment's `-->` closes is read with it,
 * and the strict grammar refuses the `<!--` inside it. The first such opening
 * is the comment; any after it are in its text.
 */
function unclosedDirective(source: string, view: string, from: number, starts: readonly number[], context: ParseContext): (DirectiveComment & { at: number }) | undefined {
  const shape = new RegExp(DIRECTIVE_SHAPE_RE.source, 'g');
  shape.lastIndex = from;
  // `matchAll` starts where `lastIndex` is, and refuses a pattern without
  // `g` with a TypeError, where `exec` would answer its first match for
  // ever and this walk never end.
  for (const match of view.matchAll(shape)) {
    const kind = match[1]!.toLowerCase();
    if (!kind.startsWith('assert') && !kind.startsWith('spec-')) continue;
    const { line, column } = locate(starts, match.index);
    return {
      at: match.index,
      location: { file: context.file, relativeFile: context.relativeFile, line, column },
      kind,
      attributes: [],
      raw: firstLine(source, match.index),
      strict: 'it is never closed: close it with -->',
      notRead: NEVER_CLOSED,
    };
  }
  return undefined;
}

const BLOCKS: Readonly<Record<Block['kind'], MaskedContext>> = { fenced: 'fenced code', indented: 'indented code', html: 'raw HTML' };

/**
 * What blanked an offset of the scanned text: the front matter, a block, or
 * else a code span, the one construct left. The body starts at 0 in a document
 * with no front matter, so nothing is before it.
 */
function maskedBy(scan: MarkdownScan, offset: number): MaskedContext {
  if (offset < scan.bodyStart) return 'front matter';
  const block = scan.blocks.find((candidate) => candidate.start <= offset && offset < candidate.end);
  return block === undefined ? 'code span' : BLOCKS[block.kind];
}

export type { Claim, ListItem, MarkdownScan };

/**
 * The claims of a document, read as every document is read here, and the scan
 * they were read from, for what `spec-guard claims` asks of each item: where a
 * directive lies, and what the item says in its own words (ADR-0020). With
 * them the line of the body its status is written on, which is structure, not
 * prose: `**Status**: Implemented` is the document's status, and no label in a
 * sentence.
 */
export function claimsIn(
  source: string,
  vocabulary: readonly string[],
): { readonly claims: Claim[]; readonly scan: MarkdownScan; readonly statusLine: number | undefined } {
  const scan = scanMarkdown(source);
  return { claims: findClaims(scan, vocabulary), scan, statusLine: statusOf(scan).line };
}
