/**
 * The directive grammar a run reads, and the one list of what became of each
 * directive (ADR-0021).
 *
 * The parser keeps every directive-shaped comment as written, with what the
 * strict grammar refuses in it, whatever the grammar: a document is parsed
 * once, and a watch session or the MCP server holds that parse whichever
 * grammar asks. The grammar is applied here, where a run knows it.
 */

import { NEVER_CLOSED } from './directives.js';
import type { AssertionResult, DirectiveComment, DirectiveError, DirectiveRecord, Grammar, InactiveSpec, SourceLocation } from './types.js';

/** The default: a directive is read as every release since the first reads one, and one that closes too late or never is refused (ADR-0021, amended 2026-12-22). */
export const LENIENT: Grammar = { mode: 'lenient', allow: [] };

/** The two attributes that make a rule match more than its literal text, which a strict gate can require be declared. */
export const WIDENING_ATTRIBUTES: readonly string[] = ['regex', 'ignore-case'];

/** One directive's place, as a key: no two directives start at one. */
export function locationKey(location: SourceLocation): string {
  return `${location.relativeFile}\u0000${location.line}\u0000${location.column}`;
}

/** A widening attribute the grammar does not allow, as a clause. */
function widening(comment: DirectiveComment, allow: readonly string[]): string | undefined {
  const name = comment.attributes.find((attribute) => WIDENING_ATTRIBUTES.includes(attribute.name) && !allow.includes(attribute.name))?.name;
  return name === undefined
    ? undefined
    : `"${name}" makes the rule match more than its literal text, and the configuration's "grammar" does not allow it: add it to "allow", or remove it`;
}

/**
 * What the strict grammar refuses in a document's comments, as errors.
 *
 * A comment in code is documentation and refused nothing, strict or not, and
 * one inside another comment is said with that one. One the reader could not
 * read under either grammar (`refused`) is said once, in its own words.
 */
export function strictErrors(comments: readonly DirectiveComment[], grammar: Grammar, refused: ReadonlySet<string>): DirectiveError[] {
  if (grammar.mode !== 'strict') return [];
  const errors: DirectiveError[] = [];
  for (const comment of comments) {
    if (comment.notRead !== undefined && comment.notRead !== NEVER_CLOSED) continue;
    if (refused.has(locationKey(comment.location))) continue;
    const problem = comment.strict ?? widening(comment, grammar.allow);
    if (problem !== undefined) errors.push({ location: comment.location, raw: comment.raw, message: `Under the strict grammar, ${problem}.` });
  }
  return errors;
}

/**
 * Every directive-shaped comment of spec-guard's (`@assert...`) and what the
 * run did with it, in the order the comments were given.
 *
 * Read from the lists a report already has, so it cannot say otherwise than
 * they do: an error at a directive's place makes it `invalid`, with the
 * error's words; one no grammar reads, or whose document is not in force, is
 * `not-run` with why; one executed `passed` or `failed` as its result did;
 * and one left out of the run, by a selection or `--fail-fast`, is `not-run`.
 * Another tool's `@spec-...` comment is its own, and only an error says it.
 */
export function directiveRecords(
  comments: readonly DirectiveComment[],
  results: readonly AssertionResult[],
  errors: readonly DirectiveError[],
  inactiveSpecs: readonly InactiveSpec[],
  planned: ReadonlySet<string>,
): DirectiveRecord[] {
  // One error at most at a directive: one the strict grammar refuses never
  // resolves, and one the lenient grammar cannot read is said once.
  const invalid = new Map(errors.map((error) => [locationKey(error.location), error.message]));
  const ran = new Map(results.map((result) => [locationKey(result.location), result.ok]));
  const withheld = new Map(inactiveSpecs.map((spec) => [spec.file, spec.status]));
  return comments
    .filter((comment) => comment.kind.startsWith('assert'))
    .map((comment): DirectiveRecord => {
      const key = locationKey(comment.location);
      const record = { location: comment.location, kind: comment.kind, attributes: comment.attributes };
      const message = invalid.get(key);
      if (message !== undefined) return { ...record, outcome: 'invalid', reason: message };
      if (comment.notRead !== undefined) return { ...record, outcome: 'not-run', reason: comment.notRead };
      const status = withheld.get(comment.location.relativeFile);
      if (status !== undefined) return { ...record, outcome: 'not-run', reason: `inactive document (status: ${status})` };
      const ok = ran.get(key);
      if (ok !== undefined) return { ...record, outcome: ok ? 'passed' : 'failed' };
      return { ...record, outcome: 'not-run', reason: planned.has(key) ? 'not run: --fail-fast stopped the run first' : 'not selected' };
    });
}
