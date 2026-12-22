/**
 * Which comment of a document reads which: every opening `<!-- @kind` it
 * holds, and what became of each.
 *
 * A comment runs to the first `-->` after it, whoever's that is, so one left
 * open takes in the comments after it, and a rule among them is never read.
 * That used to pass without a word (ADR-0021, amended 2026-12-22). So one walk
 * over the openings gives each `@assert` one answer: it is read, or refused,
 * or inside a comment that is refused, or quoted in one that reads clean, or
 * escaped, or in code. The walk has no other branch, so there is no shape of
 * document to have left out.
 *
 * What a kind takes, and what of a document is code, `parser.ts` says.
 */

import { locate } from './text.js';
import type { DirectiveComment, DirectiveError, MaskedContext, MaskedDirective, SourceLocation, WrittenAttribute } from './types.js';

const CLOSE = '-->';

/** Where a comment with no `-->` after it ends: past the end of any document. */
const NEVER = Number.POSITIVE_INFINITY;

/** Why no grammar reads a directive-shaped comment with no `-->` after it, or an escaped one that holds another. */
export const NEVER_CLOSED = 'never closed';

/* --------------------------------------------------------------- attributes */

/** An attribute as written, and where in the text it stands. */
interface PlacedAttribute extends WrittenAttribute {
  start: number;
  end: number;
  /** Where the opening quote of its value stands, or its name ends where it has none. */
  quoteAt: number;
}

/** What a `.` does not match, which a backslash therefore does not escape: the line ends of a regular expression. */
const LINE_ENDS = new Set(['\n', '\r', String.fromCharCode(0x2028), String.fromCharCode(0x2029)]);

const EQUALS_RE = /\s*=\s*/y;
const UNQUOTED_RE = /[^\s"'=<>`]+/y;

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

/**
 * The attributes of a directive's body, in order: the one reader of them, so
 * that what a rule is given, what its record shows and what a quoted value
 * hides cannot disagree.
 *
 * An attribute is a name and, optionally, `=` and a value: in double or single
 * quotes, where a backslash takes the character after it, or a run without
 * space, quotes, `=`, `<`, `>` or a backtick. A quoted value with no end, or
 * with a backslash straight before a line end, is none, and its name reads as
 * bare. Whatever is no attribute is passed over.
 *
 * It reads what one regular expression used to, and finds the end of a quoted
 * value with `indexOf`: the expression ran out of stack on a value of about
 * 8 MB, and threw.
 */
export function* readAttributes(text: string): Generator<PlacedAttribute> {
  const names = /[a-zA-Z][\w-]*/g;
  const slashFrom = (from: number): number => {
    const found = text.indexOf('\\', from);
    return found === -1 ? text.length : found;
  };
  // The first backslash at or after the last value asked for, so that values
  // with none in them do not each search the rest of the text for one.
  let slash = 0;
  /** Where the value whose opening quote is before `from` ends, or -1 where it is no value. */
  const closingQuote = (quote: string, from: number): number => {
    let end = text.indexOf(quote, from);
    // mutation-equivalent next-line ConditionalExpression `slash < from` -> `true`: a cache, which answers as the search it saves would
    // mutation-equivalent next-line EqualityOperator `slash < from` -> `slash <= from`: a search from where the last answer is finds it again
    if (slash < from) slash = slashFrom(from);
    // mutation-equivalent next-line EqualityOperator `at < end` -> `at <= end`: a backslash and a quote are never at one place
    for (let at = slash; at < end; at = slashFrom(at + 2)) {
      if (LINE_ENDS.has(text[at + 1]!)) return -1;
      if (at + 1 === end) end = text.indexOf(quote, end + 1);
    }
    return end;
  };

  for (let named = names.exec(text); named !== null; named = names.exec(text)) {
    let read: PlacedAttribute = { name: named[0].toLowerCase(), value: 'true', quoting: 'bare', start: named.index, quoteAt: names.lastIndex, end: names.lastIndex };
    EQUALS_RE.lastIndex = read.end;
    if (EQUALS_RE.test(text)) {
      const from = EQUALS_RE.lastIndex;
      const quote = text[from];
      if (quote === '"' || quote === "'") {
        const close = closingQuote(quote, from + 1);
        if (close !== -1) read = { ...read, value: unescape(text.slice(from + 1, close)), quoting: quote === '"' ? 'double' : 'single', quoteAt: from, end: close + 1 };
      } else {
        UNQUOTED_RE.lastIndex = from;
        if (UNQUOTED_RE.test(text)) read = { ...read, value: unescape(text.slice(from, UNQUOTED_RE.lastIndex)), quoting: 'unquoted', end: UNQUOTED_RE.lastIndex };
      }
    }
    names.lastIndex = read.end;
    yield read;
  }
}

/** The attributes of a directive's body as written, in order, a repeated one each time. */
export function writtenAttributes(input: string): WrittenAttribute[] {
  return Array.from(readAttributes(input), ({ name, value, quoting }) => ({ name, value, quoting }));
}

/* ----------------------------------------------------------------- openings */

/** A document as the walk reads it: three texts of one length, so that an offset in one is an offset in each. */
export interface DocumentText {
  /** The document as written. */
  readonly source: string;
  /** The source with its code and front matter blanked: what directives are read from. */
  readonly view: string;
  /** The view with its comments blanked too: what a renderer shows. */
  readonly shown: string;
  /** Where each line starts. */
  readonly starts: readonly number[];
  /** The place an offset is reported at. */
  readonly place: (at: number) => SourceLocation;
}

/**
 * The opening of a comment that names a kind, wherever it is written. The
 * kind may run into the comment's own `-->`, whose dashes it takes for its
 * own: `kindOf` ends it there.
 */
const OPENING_RE = /<!--\s*@([a-zA-Z][\w-]*)/g;

interface Opening {
  at: number;
  /** Where its kind starts, straight after the `@`. */
  kindAt: number;
  end: number;
  /** Whether any of it is in code or front matter, where it opens nothing. */
  masked: boolean;
}

/**
 * Every opening in the source, and whether the view holds it. The source says
 * what is one: blanking a code span between a `<!--` and an `@` makes an
 * opening in the view that nobody wrote.
 */
function openingsIn({ source, view }: DocumentText): Opening[] {
  return [...source.matchAll(OPENING_RE)].map((match) => {
    const end = match.index + match[0].length;
    return { at: match.index, kindAt: end - match[1]!.length, end, masked: !view.startsWith(match[0], match.index) };
  });
}

/**
 * Where the comment opened at an offset ends: at the next `-->`, or `NEVER`.
 * Asked in the order of the openings, so that the text is searched once.
 *
 * The search starts at the opening and not after its kind, which has the
 * dashes in it where the comment closes straight after: `<!-- @todo-->` is a
 * whole comment.
 */
function closesIn(text: string): (at: number) => number {
  let close = -1;
  return (at) => {
    // mutation-equivalent next-line ConditionalExpression `close < at` -> `true`: a cache, which answers as the search it saves would
    // mutation-equivalent next-line EqualityOperator `close < at` -> `close <= at`: a `<!--` and a `-->` are never at one place
    if (close < at) {
      const found = text.indexOf(CLOSE, at);
      close = found === -1 ? NEVER : found;
    }
    return close;
  };
}

interface Kind {
  /** As written, which a message quotes. */
  written: string;
  /** Lowercased, as it is read. */
  kind: string;
}

/** The kind of an opening, and where the body of its comment starts. */
function kindOf(text: string, { kindAt, end }: Opening, close: number): Kind & { bodyAt: number } {
  const bodyAt = Math.min(end, close);
  const written = text.slice(kindAt, bodyAt);
  return { written, kind: written.toLowerCase(), bodyAt };
}

const isAssert = (kind: string): boolean => kind.startsWith('assert');
/** Whether the strict grammar holds a comment of this kind to being closed: a rule of spec-guard's, or a `spec-*` tool's. */
const isFamily = (kind: string): boolean => isAssert(kind) || kind.startsWith('spec-');

/** Where each `<!--` of a text stands, in order. */
function* opensIn(text: string): Generator<number> {
  let at = -1;
  while ((at = text.indexOf('<!--', at + 1)) !== -1) yield at;
}

/**
 * Where in the view a body that reads clean - attributes, each after space,
 * and nothing else - has a `<!--` that is text: in a quoted value, on the line
 * of its opening quote. Undefined for a body that does not read clean.
 *
 * A quote left open anywhere in a body leaves a stray character somewhere in
 * it, or closes on that line. A clean body has a `<!--` in its quoted values
 * alone, since nothing else an attribute is made of takes a `<`.
 */
function quotedOpens({ view, starts }: DocumentText, from: number, to: number): Set<number> | undefined {
  const body = view.slice(from, to);
  const quoted = new Set<number>();
  let at = 0;
  for (const { start, quoteAt, end } of readAttributes(body)) {
    if (start === at || body.slice(at, start).trim() !== '') return undefined;
    const nextLine = starts[locate(starts, from + quoteAt).line] ?? view.length;
    for (const open of opensIn(body.slice(quoteAt, Math.min(end, nextLine - from)))) quoted.add(from + quoteAt + open);
    at = end;
  }
  return body.slice(at).trim() === '' ? quoted : undefined;
}

/**
 * The first `<!--` in a comment's body that is not quoted, or undefined where
 * there is none. The dashes of one may be those of the comment's `-->`, as in
 * `<!-->`.
 */
function firstOpen(view: string, from: number, close: number, quoted: ReadonlySet<number>): number | undefined {
  for (const open of opensIn(view.slice(from, close + CLOSE.length))) {
    if (!quoted.has(from + open)) return from + open;
  }
  return undefined;
}

/**
 * Whether the opening at an offset is escaped: an odd number of backslashes
 * stands before it, and no comment holds it, since in a comment a backslash is
 * a character like another.
 */
function isEscaped({ view, shown }: DocumentText, at: number): boolean {
  let before = at;
  while (view[before - 1] === '\\') before -= 1;
  // mutation-equivalent next-line ArithmeticOperator `at - before` -> `at + before`: a sum and a difference are odd together
  return (at - before) % 2 === 1 && shown.startsWith('<!--', at);
}

/**
 * Whether the lenient grammar reads a comment without an error: its kind is
 * one it knows, and every attribute one the kind takes.
 *
 * The bodies of openings that one `-->` ends lie in each other, and two
 * readings that come to one attribute go on as one. So what a reading of the
 * same kind came to and failed after fails at once: read again each time, n
 * openings, each in the value of the last, cost n readings of the whole.
 */
function lenientReads(view: string, takes: ReadonlyMap<string, ReadonlySet<string>>): (kind: string, from: number, close: number) => boolean {
  const failed = new Map<string, Set<number>>();
  return (kind, from, close) => {
    const allowed = takes.get(kind);
    if (allowed === undefined) return false;
    const seen = failed.get(kind) ?? new Set();
    // mutation-equivalent next-line CallExpression `failed.set(kind, seen);` -> `;`: a cache, and a reading that starts afresh comes to the same end
    failed.set(kind, seen);
    for (const { name, start } of readAttributes(view.slice(from, close))) {
      const at = from + start;
      if (!allowed.has(name) || seen.has(at)) return false;
      // mutation-equivalent next-line CallExpression `seen.add(at);` -> `;`: a cache, and a reading that goes on comes to the same end
      seen.add(at);
    }
    return true;
  };
}

/* -------------------------------------------------------------- the wording */

type Finding = Pick<DirectiveError, 'message' | 'hint'>;

const SYNTAX_SHOWN = 'if it shows the syntax, put it in backticks or a code fence, where it is not run';

/** Where another opening is, for a message, and what to close a comment before, for its hint: on one line, only a column tells the two apart. */
function whereIs(other: SourceLocation, comment: SourceLocation): { there: string; before: string } {
  const line = `line ${other.line}`;
  const column = `column ${other.column}`;
  return other.line === comment.line ? { there: `${line}, ${column}`, before: column } : { there: line, before: line };
}

/** What a comment that never closes, and that is an `@assert` or holds `held` of them, is told. */
function neverClosed({ written, kind }: Kind, held: number, there: string): Finding {
  if (isAssert(kind)) {
    const others = held === 0 ? '' : held === 1 ? ', nor is the @assert comment after it, which is inside it' : `, nor are the ${held} @assert comments after it, which are inside it`;
    return { message: `"@${written}" is never closed: no ${CLOSE} follows it, so it is not read${others}`, hint: `close it with ${CLOSE}; ${SYNTAX_SHOWN}` };
  }
  const lost = held === 1 ? `the @assert comment at ${there} inside it is not read` : `the ${held} @assert comments from ${there} on inside it are not read`;
  return { message: `this @${written} comment is never closed, so ${lost}`, hint: `close it with ${CLOSE}` };
}

/**
 * What a comment that closes only after another has opened in it is told.
 * `openQuote` says that a quote left open may be why it did not close before.
 */
function closedLate({ written, kind }: Kind, held: number, { there, before }: { there: string; before: string }, openQuote: boolean): Finding {
  const close = openQuote
    ? `close a quote left open or remove a stray character, or close the comment with ${CLOSE} before ${before}`
    : `close it with ${CLOSE} before ${before}`;
  if (isAssert(kind)) return { message: `"@${written}" is not closed before the comment at ${there} opens, so neither is read`, hint: `${close}; ${SYNTAX_SHOWN}` };
  const lost = held === 1 ? `the @assert comment at ${there} opens, so that one is not read` : `the ${held} @assert comments from ${there} on, so they are not read`;
  return { message: `this @${written} comment is not closed before ${lost}`, hint: close };
}

/* ----------------------------------------------------------------- the walk */

/** A comment's record, and where it opens, by which the records are put in order. */
export type PlacedComment = DirectiveComment & { at: number };

/** A comment that closes: read whole, or with the finding that says why not. */
export interface ClosedComment extends Kind {
  at: number;
  location: SourceLocation;
  /** What stands between its kind and its `-->`. */
  body: string;
  raw: string;
  /** Whether another `<!--` stands in it, outside a quoted value. */
  opensAnother: boolean;
  /** Why it is not read, where it closes too late: in place of its own errors, which would be about text that is not its own. */
  finding: Finding | undefined;
}

/** What became of every opening of a document. */
export interface DocumentComments {
  closed: ClosedComment[];
  /** The records of the openings nothing reads: held, never closed, escaped or masked. */
  unread: PlacedComment[];
  /** The error of the comment that never closes, where a rule is lost to it. */
  unclosed: DirectiveError | undefined;
  masked: MaskedDirective[];
}

/**
 * Every comment of a document that names a kind, and what became of it.
 *
 * `takes` is the attributes of each kind spec-guard knows, and `contextOf`
 * what hides an offset of the view, asked in the order of the offsets.
 */
export function readComments(document: DocumentText, takes: ReadonlyMap<string, ReadonlySet<string>>, contextOf: (at: number) => MaskedContext): DocumentComments {
  const openings = openingsIn(document);
  const { closed, unread, unclosed } = walk(document, openings.filter(({ masked }) => !masked), takes);
  const masked = maskedComments(document, openings.filter((opening) => opening.masked), contextOf);
  for (const { comment } of masked) unread.push(comment);
  return { closed, unread, unclosed, masked: masked.map(({ comment, inside }) => ({ location: comment.location, inside })) };
}

/** The text from an offset to the end of its line, as the scanner counts lines. */
function restOfLine({ source, starts }: DocumentText, at: number): string {
  let end = starts[locate(starts, at).line] ?? source.length;
  while (source[end - 1] === '\n' || source[end - 1] === '\r') end -= 1;
  return source.slice(at, end);
}

/**
 * One walk forward over the openings that are not masked. The next one outside
 * a comment already read is a comment, which runs to the next `-->`, or to the
 * end of the document; the walk goes on after it, and every opening in it is
 * held by it or quoted by it.
 */
function walk(document: DocumentText, openings: readonly Opening[], takes: ReadonlyMap<string, ReadonlySet<string>>): Pick<DocumentComments, 'closed' | 'unread' | 'unclosed'> {
  const { source, view, place } = document;
  const closed: ClosedComment[] = [];
  const unread: PlacedComment[] = [];
  let unclosed: DirectiveError | undefined;
  const closeOf = closesIn(view);
  const reads = lenientReads(view, takes);
  const record = (at: number, kind: string, more: Pick<DirectiveComment, 'strict' | 'notRead'>): PlacedComment =>
    ({ at, location: place(at), kind, attributes: [], raw: restOfLine(document, at), ...more });
  const neverRead = (at: number, kind: string): PlacedComment => record(at, kind, { strict: 'it is never closed: close it with -->', notRead: NEVER_CLOSED });

  for (let i = 0; i < openings.length; ) {
    const opening = openings[i]!;
    i += 1;
    const { at } = opening;
    const close = closeOf(at);
    const closes = close !== NEVER;
    const { written, kind, bodyAt } = kindOf(view, opening, close);
    // No quote is trusted in a comment that never closes, or in one that does
    // not read clean: one left open may have taken in another comment.
    const quoted = (closes ? quotedOpens(document, bodyAt, close) : undefined) ?? new Set<number>();
    const first = firstOpen(view, bodyAt, close, quoted);

    // An escaped opening is an example in prose, and holds nothing: the walk
    // goes on straight after its kind. One that closes itself is read as any
    // other, and one that is read today though another opens in it is refused
    // below, since passed over it would be a check lost without a word.
    if ((first !== undefined || !closes) && isEscaped(document, at) && !(closes && isAssert(kind) && reads(kind, bodyAt, close))) {
      if (isFamily(kind)) unread.push(neverRead(at, kind));
      continue;
    }

    const location = place(at);
    const inside: Array<{ at: number; kind: string }> = [];
    // mutation-equivalent next-line EqualityOperator `openings[i]!.at < close` -> `openings[i]!.at <= close`: a `<!--` and a `-->` are never at one place
    for (; i < openings.length && openings[i]!.at < close; i += 1) {
      const inner = openings[i]!;
      if (!quoted.has(inner.at)) inside.push({ at: inner.at, kind: kindOf(view, inner, close).kind });
    }
    const held = inside.filter((one) => isAssert(one.kind));
    for (const one of held) unread.push(record(one.at, one.kind, { notRead: `inside the comment at line ${location.line}` }));

    if (closes) {
      // What it did not close before: any comment, where it is a rule, and
      // only a rule where it is another tool's, whose text is its own.
      const late = isAssert(kind) ? first : held[0]?.at;
      let finding: Finding | undefined;
      if (late !== undefined) {
        const openQuote = /["']/.test(view.slice(bodyAt, first)) && quotedOpens(document, bodyAt, first!) === undefined;
        finding = closedLate({ written, kind }, held.length, whereIs(place(late), location), openQuote);
      }
      closed.push({
        at,
        location,
        written,
        kind,
        body: view.slice(bodyAt, close),
        raw: source.slice(at, close + CLOSE.length),
        opensAnother: first !== undefined,
        finding,
      });
      continue;
    }

    // It runs to the end of the document, and every opening left is in it.
    if (isAssert(kind) || held.length > 0) {
      const { there } = whereIs(place(held[0]?.at ?? at), location);
      unclosed = { location, raw: restOfLine(document, at), ...neverClosed({ written, kind }, held.length, there) };
    }
    // The strict grammar refuses the first comment here that is its business,
    // unless the finding above says it already of the one around it.
    const refused = isFamily(kind) ? { at, kind } : held.length === 0 ? inside.find((one) => isFamily(one.kind)) : undefined;
    if (refused !== undefined) unread.push(neverRead(refused.at, refused.kind));
  }
  return { closed, unread, unclosed };
}

/**
 * Every `@assert` that is in code or front matter, all of it or a part:
 * documentation, which no grammar reads or refuses. `parser.ts` says what
 * "clearly meant to be a directive" is, and this is its test.
 */
function maskedComments(document: DocumentText, openings: readonly Opening[], contextOf: (at: number) => MaskedContext): Array<{ comment: PlacedComment; inside: MaskedContext }> {
  const { source, view, place } = document;
  const found: Array<{ comment: PlacedComment; inside: MaskedContext }> = [];
  const closeOf = closesIn(source);
  for (const opening of openings) {
    const { at } = opening;
    const close = closeOf(at);
    const { kind, bodyAt } = kindOf(source, opening, close);
    if (!isAssert(kind)) continue;
    // What its `@` stands in, or its `<!--` where only that is in code.
    const sign = opening.kindAt - 1;
    const inside = contextOf(view[sign] === '@' ? at : sign);
    const closes = close !== NEVER;
    found.push({
      inside,
      comment: {
        at,
        location: place(at),
        kind,
        attributes: closes ? writtenAttributes(source.slice(bodyAt, close)) : [],
        raw: closes ? source.slice(at, close + CLOSE.length) : restOfLine(document, at),
        notRead: `inside ${inside}`,
      },
    });
  }
  return found;
}
