/**
 * The grammar of a record's name: ASCII, compared exactly, with no case
 * folding and no normalisation.
 *
 *     slug  = lower *(lower / digit) 1*("-" word)   ; two words or more, a letter first
 *     dated = real-date "-" lower *(lower / digit) *("-" word)
 *     name  = dated / slug
 *
 * A slug is at most 100 characters, and so is the part of a dated name after
 * its date. Every slug and record name of dev-method's narrower profile is a
 * name here; the tools also read repositories that are not on dev-method
 * (docs/records/2026-12-13-one-grammar-for-record-names.md).
 *
 * One function decides it, `whyNotARecordName`, so the answer a tool gives a
 * file's stem and the reason it gives a malformed citation cannot drift
 * apart.
 */

/** The longest slug, and the longest part of a dated name after its date. */
export const SLUG_MAX_LENGTH = 100;

/** A record's name: a slug, or a real date and the words after it. */
export type RecordName =
  | { readonly kind: 'slug'; readonly name: string }
  | { readonly kind: 'dated'; readonly name: string; readonly date: string; readonly slug: string };

/**
 * `YYYY-MM-DD` at the start of a text, its year not starting with zero and
 * no digit after its day: the shape of a date, real or not. `20200925-x` and
 * `0014-x` do not have it.
 */
export const DATE_SHAPE = /^[1-9]\d{3}-\d{2}-\d{2}(?!\d)/;

const WHOLE_DATE = /^([1-9]\d{3})-(\d{2})-(\d{2})$/;

const HYPHEN = 0x2d;

/** `a` to `z`. */
function isLower(code: number): boolean {
  return code >= 0x61 && code <= 0x7a;
}

/** `0` to `9`. */
function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

/** Whether a year of the Gregorian calendar has a 29 February. */
function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/** The days in a month of a year, the month counted from 1. */
function daysIn(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** Whether the whole text is `YYYY-MM-DD` and a day of the Gregorian calendar, leap years counted. */
export function isRealDate(text: string): boolean {
  const date = WHOLE_DATE.exec(text);
  if (date === null) return false;
  const year = Number(date[1]!);
  const month = Number(date[2]!);
  const day = Number(date[3]!);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month);
}

/**
 * Why the whole text is not a record name, or null when it is one.
 *
 * The first rule it breaks, in this order: a character a name cannot hold, a
 * hyphen at either end or two together, a single word, then the date's rules
 * for a text that opens with a date's shape and the slug's for any other.
 */
export function whyNotARecordName(text: string): string | null {
  if (text === '') return 'nothing is written';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (isLower(code) || isDigit(code) || code === HYPHEN) continue;
    if (code >= 0x41 && code <= 0x5a) return 'upper case';
    if (code === 0x5f) return 'an underscore';
    return 'a character other than a-z, 0-9 and -';
  }
  if (text.startsWith('-')) return 'a hyphen at its start';
  if (text.endsWith('-')) return 'a hyphen at its end';
  if (text.includes('--')) return 'two hyphens together';
  if (!text.includes('-')) return 'a single word';
  if (DATE_SHAPE.test(text)) {
    if (!isRealDate(text.slice(0, 10))) return 'a date that is no day of the calendar';
    if (text.length === 10) return 'no words after its date';
    if (text.charCodeAt(10) !== HYPHEN) return 'no hyphen after its date';
    if (!isLower(text.charCodeAt(11))) return 'a digit opening the words after its date';
    if (text.length - 11 > SLUG_MAX_LENGTH) return `more than ${SLUG_MAX_LENGTH} characters after its date`;
    return null;
  }
  if (!isLower(text.charCodeAt(0))) return 'a digit opening it';
  if (text.length > SLUG_MAX_LENGTH) return `more than ${SLUG_MAX_LENGTH} characters`;
  return null;
}

/** The whole text as a record name, or null where it is none. */
export function parseRecordName(text: string): RecordName | null {
  if (whyNotARecordName(text) !== null) return null;
  if (isLower(text.charCodeAt(0))) return { kind: 'slug', name: text };
  return { kind: 'dated', name: text, date: text.slice(0, 10), slug: text.slice(11) };
}

/** Whether the whole text is a slug: a record name with no date. */
export function isSlug(text: string): boolean {
  return isLower(text.charCodeAt(0)) && whyNotARecordName(text) === null;
}
