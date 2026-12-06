/**
 * Offset arithmetic shared by everything that reads source files.
 *
 * These three functions are the entire vocabulary spec-guard needs for talking
 * about positions in a file, and they live here rather than in whichever module
 * needed them first. That is not tidiness: a second copy of "which line is this
 * offset on" is a second chance to be off by one, and a report that points at
 * the wrong line is worse than one that points nowhere. For the same reason,
 * since 2026-12-06 each is spec-core's, by which every tool of the family
 * reads lines, under the names and shapes spec-guard's library has exported.
 *
 * What a snippet of a line is cut to, and with what, is here for the same
 * reason: the engine cuts one and the reporter has to know one that was cut.
 */

import { lineStarts as coreLineStarts, locate as coreLocate, maskRanges as coreMaskRanges } from './vendor/spec-core/text/index.js';

/** Longest line snippet echoed back to the terminal. */
export const MAX_SNIPPET_LENGTH = 200;

/** What a snippet ends with where its line was longer than that. */
export const CUT_MARK = '…';

/**
 * Whether a snippet is a line that was cut, which a report in ASCII draws
 * with three dots where the mark is.
 *
 * Only a cut makes a line's snippet one longer than a snippet may be, and
 * every cut ends with the mark, so a line somebody wrote with an ellipsis at
 * its end is told apart by its length, and is left as it was written. The
 * mark is asked for beside the length because not every match is a line of a
 * file: an import rule's and a cycle's are written by the runner, at any
 * length, and end as they end.
 */
export function wasCut(snippet: string): boolean {
  return snippet.length === MAX_SNIPPET_LENGTH + 1 && snippet.endsWith(CUT_MARK);
}

/**
 * Offsets at which each line begins, index 0 line 1, as spec-core reads
 * lines: a line ends at LF, at CRLF and at a lone CR, as the rules' regular
 * expressions already read one for `^` and `$` (ADR-0007), and no line
 * follows the last line end. A lone CR ran into the line after it here, so a
 * finding after one was placed on a line the regex had not read.
 */
export function lineStarts(source: string): number[] {
  return coreLineStarts(source);
}

/** Resolves an offset to a 1-based line and column, in O(log n). */
export function locate(starts: readonly number[], index: number): { line: number; column: number } {
  const { line, column } = coreLocate(starts, index);
  return { line, column };
}

/**
 * Blanks out the given ranges, preserving every other character and every
 * line end, a CR as well as an LF.
 *
 * Offsets survive masking, which is the point: a keyword found at offset 400 of
 * the masked text is at offset 400 of the original, so it can be reported at
 * the line and column a human will find it on. Line ends are kept for the same
 * reason; a CR blanked to a space would join two lines a regex reads apart.
 */
export function maskRanges(source: string, ranges: Iterable<readonly [number, number]>): string {
  return coreMaskRanges(
    source,
    [...ranges].map(([start, end]) => ({ start, end })),
  );
}
