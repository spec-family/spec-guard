/**
 * The conformance vector: the cases every tool that copies `records` runs
 * its own reading over, and must agree on with this module, apart from the
 * exceptions listed here with their reasons. A disagreement that is not
 * listed fails that tool's suite.
 *
 * Every part of it is frozen, so one suite's glue cannot change it for the
 * next test file in the same worker. It is copied with the module and only
 * tests import it; `index.ts` does not export it (docs/records/2026-12-13-one-grammar-for-record-names.md).
 */

/** A file, how its stem reads, and the record it names without and with its stem declared as its `id`. */
export type VectorStem = {
  readonly path: string;
  readonly reading: 'dated' | 'numbered' | 'slug' | 'other';
  /** For a numbered stem, its prefix as written (null for a bare number) and its digits. */
  readonly number: { readonly prefix: string | null; readonly digits: string } | null;
  /** `recordNameOfFile(path, null)`. */
  readonly named: string | null;
  /** `recordNameOfFile(path, stem)`, the stem declared where `declaredBy` says. */
  readonly declared: string | null;
  readonly declaredBy: 'front matter' | 'directive';
  /** The file's title, its H1, where a tool reads one beside the stem. `slugNumber` is read with it. */
  readonly title?: string;
  /**
   * `slugReadAsNumber(path, title, null)`, with the row's `title` where it
   * has one, as where it read the number, its prefix and its digits: the
   * foreign number its whole-slug name takes, which spec-graph's
   * `slug-read-as-number` reports for the file with no `id`. Absent where
   * the name takes none. The stem declared as the file's `id` takes it back
   * exactly where it is present, and nowhere else does that declaration
   * change how a file reads.
   */
  readonly slugNumber?: { readonly from: 'stem' | 'title'; readonly prefix: string; readonly digits: string };
  /** The files glob of a `{n}` family spec-guard reads this stem under, where the row is about one. */
  readonly numberedFiles?: string;
};

/** A heading's text, and whether the whole of it is a slug. */
export type VectorHeading = { readonly text: string; readonly slug: boolean };

/** One span `scanNameCitations` finds under `[[{slug}]]`. */
export type VectorSpan =
  | { readonly kind: 'citation'; readonly written: string; readonly name: string }
  | { readonly kind: 'malformed'; readonly written: string; readonly why: string };

/** A comment's text and every span in it, in order. */
export type VectorComment = { readonly text: string; readonly found: readonly VectorSpan[] };

/**
 * A branch, and the brief ids it may name under `brief/{id}`: after the
 * template's prefix, the run of letters, digits and hyphens up to the first
 * `_`, `/`, `.` or the end, and each start of that run that ends before a
 * hyphen or at the run's end and opens with a letter or a digit. spec-harness
 * takes the longest that names a brief, and refuses two.
 */
export type VectorBranch = { readonly branch: string; readonly candidates: readonly string[] };

/**
 * A case where one tool's reading may differ from this module's, and why,
 * keyed so that a suite finds it by lookup: `table` names the list, `key`
 * the row, its `path`, `text` or `branch`, and `aspect` which of the
 * tool's comparisons on that row may differ. A suite excuses a disagreement
 * only where all four match, so a row listed for one comparison excuses no
 * other on it.
 *
 * - `slug-glob`: spec-guard's answer for the file under a `{slug}` glob.
 * - `n-glob`: the digits spec-guard reads under the row's `numberedFiles`.
 * - `title`: spec-graph's id for the file with the row's `title`, its stem
 *   declared as its `id` or not.
 * - `declared-id`: spec-graph's id for the file with no title and its stem
 *   declared as its `id`.
 * - `file-name-id`: the id spec-brief reads from the file name, compared
 *   with this module's grammar and not with its reading of the stem: whether
 *   the id is a slug (`isSlug`) against whether the stem is one, and the id
 *   against the stem where both are. A brief's id names no family and takes
 *   no number from a title, so `readStem`'s numbered reading and
 *   `recordNameOfFile` are not compared with it.
 * - `prose`: a class of input no row can hold, `table: 'class'` with a name
 *   for the class as its key. It never excuses a disagreement on a row.
 */
export type VectorException = {
  readonly tool: 'spec-brief' | 'spec-graph' | 'spec-guard' | 'spec-harness';
  readonly table: 'stem' | 'heading' | 'comment' | 'branch' | 'class';
  readonly key: string;
  readonly aspect: 'slug-glob' | 'n-glob' | 'title' | 'declared-id' | 'file-name-id' | 'prose';
  readonly reason: string;
};

export type RecordVector = {
  readonly stem: readonly VectorStem[];
  readonly heading: readonly VectorHeading[];
  readonly comment: readonly VectorComment[];
  readonly branch: readonly VectorBranch[];
  readonly exception: readonly VectorException[];
};

export const RECORD_VECTOR: RecordVector = Object.freeze({
  stem: Object.freeze([
    Object.freeze({ path: 'docs/records/2026-12-13-one-grammar-for-record-names.md', reading: 'dated', number: null, named: '2026-12-13-one-grammar-for-record-names', declared: '2026-12-13-one-grammar-for-record-names', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/2026-11-11-vendor-the-checks.md', reading: 'dated', number: null, named: '2026-11-11-vendor-the-checks', declared: '2026-11-11-vendor-the-checks', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/2024-02-29-leap-day.md', reading: 'dated', number: null, named: '2024-02-29-leap-day', declared: '2024-02-29-leap-day', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/2026-02-29-no-leap-day.md', reading: 'dated', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/2026-13-01-x.md', reading: 'dated', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/2026-11-11T1030-x.md', reading: 'dated', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/2026-11-11.md', reading: 'dated', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/2026-11-11_notes.md', reading: 'dated', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/adr/2026-11-11-node-22-floor.md', reading: 'dated', number: null, named: '2026-11-11-node-22-floor', declared: '2026-11-11-node-22-floor', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/20200925-use-markdown.md', reading: 'other', number: null, named: null, declared: null, declaredBy: 'front matter', numberedFiles: 'docs/records/{n}-*.md' }),
    Object.freeze({ path: 'docs/adr/0007-sharding.md', reading: 'numbered', number: Object.freeze({ prefix: null, digits: '0007' }), named: null, declared: null, declaredBy: 'front matter', numberedFiles: 'docs/adr/{n}-*.md' }),
    Object.freeze({ path: 'docs/records/0014-a.md', reading: 'numbered', number: Object.freeze({ prefix: null, digits: '0014' }), named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/adr/adr-0001-use-postgres.md', reading: 'numbered', number: Object.freeze({ prefix: 'adr', digits: '0001' }), named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/adr/adr-0007.md', reading: 'numbered', number: Object.freeze({ prefix: 'adr', digits: '0007' }), named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/adr-0007.md', reading: 'numbered', number: Object.freeze({ prefix: 'adr', digits: '0007' }), named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/ADR-0007-x.md', reading: 'numbered', number: Object.freeze({ prefix: 'ADR', digits: '0007' }), named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/oauth2-login.md', reading: 'numbered', number: Object.freeze({ prefix: 'oauth', digits: '2' }), named: null, declared: 'oauth2-login', declaredBy: 'front matter', slugNumber: Object.freeze({ from: 'stem', prefix: 'oauth', digits: '2' }) }),
    Object.freeze({ path: 'docs/records/node-22-floor.md', reading: 'numbered', number: Object.freeze({ prefix: 'node', digits: '22' }), named: null, declared: 'node-22-floor', declaredBy: 'front matter', slugNumber: Object.freeze({ from: 'stem', prefix: 'node', digits: '22' }) }),
    Object.freeze({ path: 'docs/records/sha256-pins.md', reading: 'numbered', number: Object.freeze({ prefix: 'sha', digits: '256' }), named: null, declared: 'sha256-pins', declaredBy: 'front matter', slugNumber: Object.freeze({ from: 'stem', prefix: 'sha', digits: '256' }) }),
    Object.freeze({ path: 'docs/records/wasmtime-50.md', reading: 'numbered', number: Object.freeze({ prefix: 'wasmtime', digits: '50' }), named: null, declared: 'wasmtime-50', declaredBy: 'front matter', slugNumber: Object.freeze({ from: 'stem', prefix: 'wasmtime', digits: '50' }) }),
    Object.freeze({ path: 'docs/records/rfc-2119-notes.md', reading: 'numbered', number: Object.freeze({ prefix: 'rfc', digits: '2119' }), named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/rfcs/rfc-2119-notes.md', reading: 'numbered', number: Object.freeze({ prefix: 'rfc', digits: '2119' }), named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/architecture/adr-0001-use-postgres.md', reading: 'numbered', number: Object.freeze({ prefix: 'adr', digits: '0001' }), named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/adr-001-use-x.md', reading: 'numbered', number: Object.freeze({ prefix: 'adr', digits: '001' }), named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/decisions/dec-0002-y.md', reading: 'numbered', number: Object.freeze({ prefix: 'dec', digits: '0002' }), named: null, declared: 'dec-0002-y', declaredBy: 'front matter', slugNumber: Object.freeze({ from: 'stem', prefix: 'dec', digits: '0002' }) }),
    Object.freeze({ path: 'docs/proposals/prop-0001-x.md', reading: 'numbered', number: Object.freeze({ prefix: 'prop', digits: '0001' }), named: null, declared: 'prop-0001-x', declaredBy: 'front matter', slugNumber: Object.freeze({ from: 'stem', prefix: 'prop', digits: '0001' }) }),
    Object.freeze({ path: 'peps/pep-0008.md', reading: 'numbered', number: Object.freeze({ prefix: 'pep', digits: '0008' }), named: null, declared: 'pep-0008', declaredBy: 'front matter', slugNumber: Object.freeze({ from: 'stem', prefix: 'pep', digits: '0008' }) }),
    Object.freeze({ path: 'docs/rules/oauth2-login.md', reading: 'numbered', number: Object.freeze({ prefix: 'oauth', digits: '2' }), named: null, declared: 'oauth2-login', declaredBy: 'front matter', slugNumber: Object.freeze({ from: 'stem', prefix: 'oauth', digits: '2' }) }),
    Object.freeze({ path: 'docs/records/http2-push.md', reading: 'numbered', number: Object.freeze({ prefix: 'http', digits: '2' }), named: null, declared: 'http2-push', declaredBy: 'directive', slugNumber: Object.freeze({ from: 'stem', prefix: 'http', digits: '2' }) }),
    Object.freeze({ path: 'docs/decisions/use-postgres.md', reading: 'slug', number: null, named: 'use-postgres', declared: 'use-postgres', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/phase-1-x.md', reading: 'slug', number: null, named: 'phase-1-x', declared: 'phase-1-x', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/sprint-12-review.md', reading: 'slug', number: null, named: 'sprint-12-review', declared: 'sprint-12-review', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/v1-notes.md', reading: 'slug', number: null, named: 'v1-notes', declared: 'v1-notes', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/x-y.md', reading: 'slug', number: null, named: 'x-y', declared: 'x-y', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/README.md', reading: 'other', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/Use_Postgres.md', reading: 'other', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/Use-Postgres.md', reading: 'other', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/con.md', reading: 'other', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/records/use-postgres.draft.md', reading: 'other', number: null, named: null, declared: null, declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/adr/use-postgres.md', reading: 'slug', number: null, named: 'use-postgres', declared: 'use-postgres', declaredBy: 'front matter', title: 'ADR-0007: Use Postgres' }),
    Object.freeze({ path: 'docs/architecture/use-postgres.md', reading: 'slug', number: null, named: 'use-postgres', declared: 'use-postgres', declaredBy: 'front matter', title: 'ADR-0007: Use Postgres' }),
    Object.freeze({ path: 'docs/records/auth-sessions.md', reading: 'slug', number: null, named: 'auth-sessions', declared: 'auth-sessions', declaredBy: 'front matter', title: 'OAuth2 sessions', slugNumber: Object.freeze({ from: 'title', prefix: 'OAuth', digits: '2' }) }),
    Object.freeze({ path: 'docs/sprints/sprint-12.md', reading: 'slug', number: null, named: 'sprint-12', declared: 'sprint-12', declaredBy: 'front matter', numberedFiles: 'docs/sprints/sprint-{n}.md' }),
    Object.freeze({ path: 'docs/phases/phase-1.md', reading: 'slug', number: null, named: 'phase-1', declared: 'phase-1', declaredBy: 'front matter', numberedFiles: 'docs/phases/phase-{n}.md' }),
    Object.freeze({ path: 'docs/weeks/week-3.md', reading: 'slug', number: null, named: 'week-3', declared: 'week-3', declaredBy: 'front matter', numberedFiles: 'docs/weeks/week-{n}.md' }),
    Object.freeze({ path: 'docs/releases/v1-2.md', reading: 'slug', number: null, named: 'v1-2', declared: 'v1-2', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/phases/phase2-3.md', reading: 'slug', number: null, named: 'phase2-3', declared: 'phase2-3', declaredBy: 'front matter' }),
    Object.freeze({ path: 'docs/releases/v2.md', reading: 'other', number: null, named: null, declared: null, declaredBy: 'front matter', numberedFiles: 'docs/releases/v{n}.md' }),
    Object.freeze({ path: 'docs/records/decision-record-7.md', reading: 'slug', number: null, named: 'decision-record-7', declared: 'decision-record-7', declaredBy: 'front matter', numberedFiles: 'docs/records/decision-record-{n}.md' }),
    Object.freeze({ path: 'docs/notes/abcdefghijklmno-1-x.md', reading: 'numbered', number: Object.freeze({ prefix: 'abcdefghijklmno', digits: '1' }), named: null, declared: 'abcdefghijklmno-1-x', declaredBy: 'front matter', numberedFiles: 'docs/notes/abcdefghijklmno-{n}-*.md', slugNumber: Object.freeze({ from: 'stem', prefix: 'abcdefghijklmno', digits: '1' }) }),
    Object.freeze({ path: 'docs/notes/abcdefghijklmnop-1-x.md', reading: 'slug', number: null, named: 'abcdefghijklmnop-1-x', declared: 'abcdefghijklmnop-1-x', declaredBy: 'front matter', numberedFiles: 'docs/notes/abcdefghijklmnop-{n}-*.md' }),
    Object.freeze({ path: 'docs/notes/abcdefghijklmnop-1.md', reading: 'numbered', number: Object.freeze({ prefix: 'abcdefghijklmnop', digits: '1' }), named: null, declared: 'abcdefghijklmnop-1', declaredBy: 'front matter', numberedFiles: 'docs/notes/abcdefghijklmnop-{n}.md', slugNumber: Object.freeze({ from: 'stem', prefix: 'abcdefghijklmnop', digits: '1' }) }),
    Object.freeze({ path: 'docs/notes/abcdefghijklmnopq-1.md', reading: 'slug', number: null, named: 'abcdefghijklmnopq-1', declared: 'abcdefghijklmnopq-1', declaredBy: 'front matter', numberedFiles: 'docs/notes/abcdefghijklmnopq-{n}.md' }),
    Object.freeze({ path: 'docs/adr/1234567-x.md', reading: 'other', number: null, named: null, declared: null, declaredBy: 'front matter', numberedFiles: 'docs/adr/{n}-*.md' }),
    Object.freeze({ path: 'docs/adr/0001x.md', reading: 'other', number: null, named: null, declared: null, declaredBy: 'front matter', numberedFiles: 'docs/adr/{n}*.md' }),
  ]),
  heading: Object.freeze([
    Object.freeze({ text: 'oauth2-login', slug: true }),
    Object.freeze({ text: 'node-22-floor', slug: true }),
    Object.freeze({ text: 'phase-1', slug: true }),
    Object.freeze({ text: 'use-postgres', slug: true }),
    Object.freeze({ text: 'Node 22 is the floor', slug: false }),
    Object.freeze({ text: 'ADR-0007: Use Postgres', slug: false }),
    Object.freeze({ text: 'Use-Postgres', slug: false }),
    Object.freeze({ text: 'postgres', slug: false }),
    Object.freeze({ text: '2026-12-13-one-grammar-for-record-names', slug: false }),
  ]),
  comment: Object.freeze([
    Object.freeze({ text: '// see [[use-postgres]]', found: Object.freeze([Object.freeze({ kind: 'citation', written: '[[use-postgres]]', name: 'use-postgres' })]) }),
    Object.freeze({ text: '// [[2026-12-13-one-grammar-for-record-names]] says why', found: Object.freeze([Object.freeze({ kind: 'citation', written: '[[2026-12-13-one-grammar-for-record-names]]', name: '2026-12-13-one-grammar-for-record-names' })]) }),
    Object.freeze({ text: '// [[x-y]] and [[y-z]]', found: Object.freeze([Object.freeze({ kind: 'citation', written: '[[x-y]]', name: 'x-y' }), Object.freeze({ kind: 'citation', written: '[[y-z]]', name: 'y-z' })]) }),
    Object.freeze({ text: '// [[[x-y]]]', found: Object.freeze([Object.freeze({ kind: 'citation', written: '[[x-y]]', name: 'x-y' })]) }),
    Object.freeze({ text: '// [[X-Y]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[X-Y]]', why: 'upper case' })]) }),
    Object.freeze({ text: '// [[x_y-z]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[x_y-z]]', why: 'an underscore' })]) }),
    Object.freeze({ text: '// [[x--y]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[x--y]]', why: 'two hyphens together' })]) }),
    Object.freeze({ text: '// [[-x-y]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[-x-y]]', why: 'a hyphen at its start' })]) }),
    Object.freeze({ text: '// [[2026-02-30-x]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[2026-02-30-x]]', why: 'a date that is no day of the calendar' })]) }),
    Object.freeze({ text: '// [[\uFF58-y]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[\uFF58-y]]', why: 'a character other than a-z, 0-9 and -' })]) }),
    Object.freeze({ text: '// [[\u0445-y]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[\u0445-y]]', why: 'a character other than a-z, 0-9 and -' })]) }),
    Object.freeze({ text: '// [[x-y|label]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[x-y|label]]', why: 'a label after |' })]) }),
    Object.freeze({ text: '// [[ x-y ]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[ x-y ]]', why: 'spaces around the name' })]) }),
    Object.freeze({ text: '// [[a-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb]]', found: Object.freeze([Object.freeze({ kind: 'malformed', written: '[[a-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb]]', why: 'more than 100 characters' })]) }),
    Object.freeze({ text: '// [[a-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb]]', found: Object.freeze([Object.freeze({ kind: 'citation', written: '[[a-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb]]', name: 'a-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' })]) }),
    Object.freeze({ text: '[[package]]', found: Object.freeze([]) }),
    Object.freeze({ text: '[[tool.poetry]]', found: Object.freeze([]) }),
    Object.freeze({ text: '--[[ deprecated: use foo ]]', found: Object.freeze([]) }),
    Object.freeze({ text: 'const grid = [[1, 2], [3, 4]];', found: Object.freeze([]) }),
    Object.freeze({ text: '[[deprecated("use x")]] int f();', found: Object.freeze([]) }),
    Object.freeze({ text: '[[gnu::always_inline]] inline void g();', found: Object.freeze([]) }),
    Object.freeze({ text: 'if [[ -n "$x" ]]; then', found: Object.freeze([]) }),
    Object.freeze({ text: 'see [[Some Page]]', found: Object.freeze([]) }),
    Object.freeze({ text: '// [[x-y\n// ]]', found: Object.freeze([]) }),
  ]),
  branch: Object.freeze([
    Object.freeze({ branch: 'brief/012-rotate-tokens', candidates: Object.freeze(['012', '012-rotate', '012-rotate-tokens']) }),
    Object.freeze({ branch: 'brief/rotate-tokens', candidates: Object.freeze(['rotate', 'rotate-tokens']) }),
    Object.freeze({ branch: 'brief/rotate-tokens_fix', candidates: Object.freeze(['rotate', 'rotate-tokens']) }),
    Object.freeze({ branch: 'brief/rotate-tokens/part-2', candidates: Object.freeze(['rotate', 'rotate-tokens']) }),
    Object.freeze({ branch: 'brief/BR-7.x', candidates: Object.freeze(['BR', 'BR-7']) }),
    Object.freeze({ branch: 'brief/2026-12-13-rotate-tokens', candidates: Object.freeze(['2026', '2026-12', '2026-12-13', '2026-12-13-rotate', '2026-12-13-rotate-tokens']) }),
    Object.freeze({ branch: 'brief/-x', candidates: Object.freeze([]) }),
    Object.freeze({ branch: 'main', candidates: Object.freeze([]) }),
  ]),
  exception: Object.freeze([
    Object.freeze({ tool: 'spec-graph', table: 'stem', key: 'docs/adr/use-postgres.md', aspect: 'title', reason: 'graph keeps the number the title gives an undated slug stem, ADR-0007 here, as it read before names, with its stem declared or not: ADR is a family core knows, so no escape applies; a {slug} family names the same document use-postgres' }),
    Object.freeze({ tool: 'spec-graph', table: 'stem', key: 'docs/architecture/use-postgres.md', aspect: 'title', reason: 'graph keeps the number the title gives an undated slug stem, ADR-0007 here, outside any directory of its family too, with its stem declared or not: ADR is a family core knows, so no escape applies; a {slug} family names the same document use-postgres' }),
    Object.freeze({ tool: 'spec-graph', table: 'stem', key: 'docs/records/auth-sessions.md', aspect: 'title', reason: 'with no id graph keeps the foreign number the title gives an undated slug stem, OAUTH-2 here, as it read before names, and warns slug-read-as-number; declared as its id, the stem takes the number back and names the file, as core does' }),
    Object.freeze({ tool: 'spec-graph', table: 'stem', key: 'docs/sprints/sprint-12.md', aspect: 'declared-id', reason: 'declared as its id, a slug stem whose name took no foreign number keeps the number the declaration spells, SPRINT-12 here, as graph 0.29.0 read it, where core reads the slug: no escape applies, and the stem stays an alias, so the name still reaches the file' }),
    Object.freeze({ tool: 'spec-graph', table: 'stem', key: 'docs/phases/phase-1.md', aspect: 'declared-id', reason: 'declared as its id, a slug stem whose name took no foreign number keeps the number the declaration spells, PHASE-1 here, as graph 0.29.0 read it, where core reads the slug: no escape applies, and the stem stays an alias, so the name still reaches the file' }),
    Object.freeze({ tool: 'spec-graph', table: 'stem', key: 'docs/weeks/week-3.md', aspect: 'declared-id', reason: 'declared as its id, a slug stem whose name took no foreign number keeps the number the declaration spells, WEEK-3 here, as graph 0.29.0 read it, where core reads the slug: no escape applies, and the stem stays an alias, so the name still reaches the file' }),
    Object.freeze({ tool: 'spec-graph', table: 'stem', key: 'docs/releases/v1-2.md', aspect: 'declared-id', reason: 'declared as its id, a slug stem whose name took no foreign number keeps the number the declaration spells, V1-2 here, as graph 0.29.0 read it, where core reads the slug: no escape applies, and the stem stays an alias, so the name still reaches the file' }),
    Object.freeze({ tool: 'spec-graph', table: 'stem', key: 'docs/phases/phase2-3.md', aspect: 'declared-id', reason: 'declared as its id, a slug stem whose name took no foreign number keeps the number the declaration spells, PHASE2-3 here, as graph 0.29.0 read it, where core reads the slug: no escape applies, and the stem stays an alias, so the name still reaches the file' }),
    Object.freeze({ tool: 'spec-graph', table: 'class', key: 'prose-slug-read-as-number', aspect: 'prose', reason: 'BARE_REF reads a name in bare prose, a non-position, two ways: a name whose leading token is numbered, read as that number while that family exists, and an escaped name, wasmtime-50 declared as its id, which reaches its own record through that id; graph lists both in its positions property, and the first fails closed only under --strict' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/adr/adr-0001-use-postgres.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/adr/adr-0007.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/records/adr-0007.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/records/oauth2-login.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/records/node-22-floor.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/records/sha256-pins.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/records/wasmtime-50.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/records/rfc-2119-notes.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/rfcs/rfc-2119-notes.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/architecture/adr-0001-use-postgres.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/adr-001-use-x.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/decisions/dec-0002-y.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/proposals/prop-0001-x.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'peps/pep-0008.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/rules/oauth2-login.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/records/http2-push.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record; guard reads the escape from front matter only, so this directive-declared id is refused too, which fails closed' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/notes/abcdefghijklmno-1-x.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/notes/abcdefghijklmnop-1.md', aspect: 'slug-glob', reason: 'under a {slug} glob guard refuses a stem that reads as numbered and that no front matter id names, where core reads its number and names no record' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/records/20200925-use-markdown.md', aspect: 'n-glob', reason: 'a {n} family reads seven digits or more, where core reads no number' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/sprints/sprint-12.md', aspect: 'n-glob', reason: 'a {n} family reads the digits after any literal prefix, where core reads a word that numbers a part, so a slug' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/phases/phase-1.md', aspect: 'n-glob', reason: 'a {n} family reads the digits after any literal prefix, where core reads a word that numbers a part, so a slug' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/weeks/week-3.md', aspect: 'n-glob', reason: 'a {n} family reads the digits after any literal prefix, where core reads a word that numbers a part, so a slug' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/releases/v2.md', aspect: 'n-glob', reason: 'a {n} family reads the digits after any literal prefix, where core reads v as a word that numbers a part, and v2 as no name' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/records/decision-record-7.md', aspect: 'n-glob', reason: 'a {n} family reads the digits after a prefix of two words, where core reads a slug' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/notes/abcdefghijklmnop-1-x.md', aspect: 'n-glob', reason: 'a {n} family reads a prefix of any length, where core reads no number after a prefix of more than 15 letters when more text follows the number' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/notes/abcdefghijklmnopq-1.md', aspect: 'n-glob', reason: 'a {n} family reads a prefix of any length, where core reads no number after a prefix of more than 16 characters when the number ends the stem' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/adr/1234567-x.md', aspect: 'n-glob', reason: 'a {n} family reads seven digits or more, where core reads no number' }),
    Object.freeze({ tool: 'spec-guard', table: 'stem', key: 'docs/adr/0001x.md', aspect: 'n-glob', reason: 'a {n} family reads digits a letter follows, where core reads no number' }),
    Object.freeze({ tool: 'spec-brief', table: 'stem', key: 'docs/records/use-postgres.draft.md', aspect: 'file-name-id', reason: 'under id.separator "." brief reads the id from the file name up to its first separator, use-postgres here, where core reads the stem use-postgres.draft as no name; under the default _ it reads the whole stem, and agrees' }),
  ]),
});
