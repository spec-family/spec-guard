/**
 * Record names cited between two delimiters, `[[name]]` by default.
 *
 * Each text between a prefix and the first suffix after it on its line gets
 * exactly one of three answers: a citation where it is a name; malformed
 * where it is an attempted name that is not one; and nothing where it is not
 * the shape of a name at all, so that TOML's `[[package]]`, Lua's
 * `--[[ ... ]]` and C++'s `[[deprecated("x")]]` stay prose
 * (docs/records/2026-12-13-one-grammar-for-record-names.md).
 */

import { parseRecordName, whyNotARecordName, type RecordName } from './names.js';

declare const NAME_TEMPLATE: unique symbol;

/** A template, made only by `makeNameTemplate`: the brand keeps a hand-made one out of the scanner. */
export type NameTemplate = { readonly prefix: string; readonly suffix: string; readonly [NAME_TEMPLATE]: true };

/** A name cited, or an attempted name that is none, each over its whole span, delimiters included. */
export type NameScan =
  | { readonly kind: 'citation'; readonly start: number; readonly end: number; readonly written: string; readonly record: RecordName }
  | { readonly kind: 'malformed'; readonly start: number; readonly end: number; readonly written: string; readonly why: string };

const SLOT = '{slug}';

/** A letter or a digit of any script, `_` or `-`: what an attempted name is made of. Asked of one code point at a time. */
const NAME_CHARACTER = /[\p{L}\p{N}_-]/u;
/** At `lastIndex`, after a name character, a pair of surrogates read as one. */
const AFTER_NAME_CHARACTER = /(?<=[\p{L}\p{N}_-])/uy;
/** The name characters from `lastIndex` on. */
const NAME_RUN = /[\p{L}\p{N}_-]*/uy;
/** The spaces and tabs from `lastIndex` on. */
const SPACES = /[ \t]*/y;
/** The characters up to the end of the line from `lastIndex` on. */
const REST_OF_LINE = /[^\n\r]*/y;
/** A brace, anywhere. */
const BRACE = /[{}]/;
/** Whitespace or `|`, anywhere. */
const SPACE_OR_BAR = /[\s|]/;
/** Half of a surrogate pair with no other half. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const BAR = 0x7c;

/** Where a run of `pattern` that starts at `from` ends. */
function runEnd(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from;
  pattern.exec(text);
  return pattern.lastIndex;
}

/**
 * A template with `{slug}` between its prefix and its suffix, or the first of
 * its rules it breaks. Each delimiter is there, holds no whitespace and no
 * `|`, and meets a name with a character no name holds, so a delimiter never
 * runs into the text it encloses: `decision-{slug}` would read prose's
 * `decision-making-process` as a citation.
 */
export function makeNameTemplate(template: string): { readonly template: NameTemplate } | { readonly error: string } {
  const slot = template.indexOf(SLOT);
  const prefix = template.slice(0, slot);
  const suffix = template.slice(slot + SLOT.length);
  if (slot === -1 || BRACE.test(prefix) || BRACE.test(suffix)) return { error: `a template holds ${SLOT} once and no other brace` };
  if (LONE_SURROGATE.test(template)) return { error: 'a template holds half of a surrogate pair' };
  if (prefix === '') return { error: `a template has text before ${SLOT}` };
  if (suffix === '') return { error: `a template has text after ${SLOT}` };
  if (SPACE_OR_BAR.test(prefix) || SPACE_OR_BAR.test(suffix)) return { error: 'a template holds no whitespace and no |' };
  if (NAME_CHARACTER.test(Array.from(prefix).at(-1)!)) return { error: `the text before ${SLOT} ends in a character a name holds` };
  if (NAME_CHARACTER.test(Array.from(suffix)[0]!)) return { error: `the text after ${SLOT} opens with a character a name holds` };
  // Frozen, so a template cannot be emptied after it was checked.
  const made = Object.freeze({ prefix, suffix });
  return { template: made as NameTemplate };
}

/**
 * The first place at or after each `from` asked where `find` answers, kept
 * between asks, since `from` only grows. Without it a line of prefixes before
 * one far suffix would search for that suffix once for each of them.
 */
function ahead(find: (from: number) => number): (from: number) => number {
  let at = -1;
  return (from) => {
    // mutation-equivalent next-line EqualityOperator `at < from` -> `at <= from`: a search from where the last answer is finds it again
    // mutation-equivalent next-line ConditionalExpression `at < from` -> `true`: a search from before the next answer finds it again
    if (at < from) at = find(from);
    return at;
  };
}

/** Whether the code point before `at` is a name character: a prefix that opens with one must not run on from one. */
function followsNameCharacter(text: string, at: number): boolean {
  AFTER_NAME_CHARACTER.lastIndex = at;
  return AFTER_NAME_CHARACTER.test(text);
}

/**
 * The citations and the malformed attempts at one between the template's
 * delimiters, in order and apart.
 *
 * Each text between a prefix and the first suffix after it on its line is
 * read only as far as its spaces at either end, its name characters and a
 * `|` after them. A prefix ends in a character none of those is, so no text
 * is read past the next prefix, and the whole scan is as long as its input.
 * After a text that is no shape the scan goes on from the prefix's start
 * plus one, so a name in three brackets is cited as one in two is; after a
 * span, from its end.
 */
export function scanNameCitations(text: string, template: NameTemplate): NameScan[] {
  const { prefix, suffix } = template;
  // The brand is a type, and a template written by hand and cast past it
  // reaches here too. An empty suffix is found right after every prefix.
  if (suffix.length === 0) return [];
  // An empty prefix is found at every offset: it would cite whatever follows.
  if (prefix.length === 0) return [];
  const bounded = NAME_CHARACTER.test(Array.from(prefix)[0]!);
  const nextSuffix = ahead((from) => {
    const found = text.indexOf(suffix, from);
    return found === -1 ? text.length : found;
  });
  const lineEnd = ahead((from) => runEnd(REST_OF_LINE, text, from));
  const found: NameScan[] = [];
  let from = 0;
  // The bound on `from` ends the scan whatever the prefix: an empty one is
  // found at the end of the text again and again. The test above keeps one
  // from here, so the bound decides nothing on any template that arrives.
  // mutation-equivalent next-line ConditionalExpression `from <= text.length` -> `true`: a prefix that arrives is not empty, so it is never found at or past the end
  // mutation-equivalent next-line EqualityOperator `from <= text.length` -> `from < text.length`: a prefix that arrives is not empty, so it is never found at the end
  for (let start = text.indexOf(prefix); start !== -1 && from <= text.length; start = text.indexOf(prefix, from)) {
    from = start + 1;
    if (bounded && followsNameCharacter(text, start)) continue;
    const open = start + prefix.length;
    const close = nextSuffix(open);
    if (close >= lineEnd(open)) continue;
    const first = runEnd(SPACES, text, open);
    const last = runEnd(NAME_RUN, text, first);
    const after = runEnd(SPACES, text, last);
    const labelled = after !== close;
    if (labelled && text.charCodeAt(after) !== BAR) continue;
    const core = text.slice(first, last);
    if (!core.includes('-')) continue;
    const end = close + suffix.length;
    const written = text.slice(start, end);
    const why = whyNotARecordName(core) ?? (labelled ? 'a label after |' : first !== open || after !== last ? 'spaces around the name' : null);
    found.push(why === null ? { kind: 'citation', start, end, written, record: parseRecordName(core)! } : { kind: 'malformed', start, end, written, why });
    from = end;
  }
  return found;
}
