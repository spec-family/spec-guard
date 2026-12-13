# cites reads records named by their files and headings

**Decided:** 2026-12-13 by Norman Hsu, in his answer to the seven questions of the round-31 design for slug-named records

## Context

dev-method 1.10.0 names a decision record `docs/records/YYYY-MM-DD-<slug>.md`
and a rule by a heading, and has code cite either as `[[slug]]`. `cites`
knew one shape of family, an id with `{n}` and the files that number it, and
read the digits of a dated record's name as its number: under
`docs/adr/{n}-*.md`, `2026-11-11-vendor-the-checks.md` was ADR-2026, and
every record of one year was one document. A `[[slug]]` in a comment was not
read at all, so a citation of a record renamed or never written passed.

spec-core 0.2.0 reads a record's name once, in its `records` module, for
every tool of the family
([spec-core's record](https://github.com/spec-family/spec-core/blob/main/docs/records/2026-12-13-one-grammar-for-record-names.md)).

## Options

- Read `[[slug]]` with an expression of this tool's own, beside the `{n}`
  scanner: a second reading of a name that drifts from graph's, harness's and
  brief's, as the four did before.
- Read names through spec-core's `records`, with two new family shapes and
  the rules a name needs that a number does not: one document per name, and
  text in the citation's shape that is no name.

## Decision

Norman accepted the design's answers with 「全部照建議 (Recommended)」, "all
as recommended". `cites` reads through `records`:

- **Three shapes**, each with only its own keys: `{n}` with `files`;
  `{slug}` with `files` whose file name is `{slug}` and one extension; and
  `{slug}` with `headings` and `level`. A `{slug}` family is named by the
  project, never read off the specs (Q1).
- **A file under a `{slug}` pattern names a record or is refused.** One that
  reads as a number names itself where its front matter declares its stem as
  its `id` and the number is foreign: its prefix is none of a known
  family's (ADR, RFC, KEP, PROPOSAL, DESIGN, PRD or SPEC), in any
  directory. A known family's number never is, so `docs/records/adr-0007.md` is refused even with `id: adr-0007`.
- **The escape takes a file out of a `{n}` family only where a `{slug}`
  files family's pattern covers it too.** The escape exists to make a file a
  record, so a project that names no records reads its numbers as 0.36.0
  did, and a Docusaurus `id:` changes nothing (Q1, V2). The maintainer
  chose this after the review of the first implementation, which took the
  file out wherever the escape held: under a directory spec-core knows no
  family of, `docs/architecture/`, every ADR that declared an `id` was lost.
  It applies where the stem, or the title of a slug stem, read without the
  `id`, takes a foreign number, as spec-core's `slugReadAsNumber` answers
  for every tool, and the `id` declares the stem.
- **`ambiguous-citation`**, an error, for a name two documents hold in the
  families that share a template (Q7), and **`malformed-citation`**, an
  error, for text in the citation's shape that is no name. Both fail a check
  without `--strict`.
- **No owner before a name**, a template refused only where no family that
  shares it holds a document, a section's own status for a heading, and a
  successor reached by a link in a stale document's status line.
- **A `{n}` family reads no date's shape as a number**, nor a file named
  through the escape where a `{slug}` files family covers it; families read
  off the specs leave out any file spec-core does not read as a number.

## Consequences

- spec-guard 0.37.0 is a minor: a citation that now reads as a name, and a
  dated record that is no longer a number, can turn a passing run red. A
  `{n}` family left with no file but dated or escaped ones exits 2.
- A successor reached by a link is followed under `{n}` families alone
  too, so a numbered-only run can name a successor 0.36.0 did not.
- `--json` gains fields and two `rule` values, and `schemaVersion` stays
  2: nothing is removed, renamed or given another meaning.
- The `records` copy here carries the hash spec-core e476c8b gave it, the
  one the other three tools carry when they release. It was copied first at
  0f996b0, then at b15c462, where spec-core changed `records/stem.ts`, and
  last at e476c8b (spec-core 0.3.0), where a known family's number stopped
  being foreign in any directory and `slugReadAsNumber` became the one
  reading of the escape.
- `tests/cites-names.test.ts` runs spec-core's conformance vector through
  this tool's glue, and fails on a disagreement the vector does not list.
- `cites` still reads comments only; dev-method's check that slugs resolve
  reads strings and configuration values too.

## Rules changed

None: spec-guard keeps no `docs/rules/`. The decision it amends is
[ADR-0017](../adr/0017-citations-in-comments.md), with an amendment dated
2026-12-13 that links here.
