# Do the comments cite decisions in force? - `cites`

Code comments cite decisions - `// ADR-0011: the domain imports no
infrastructure`, `# see ADR-7`, `/* Q-172 */` - and the claim goes stale the
way code does: the document was never written, or it has since been superseded.
`spec-guard cites` reads the comment text of every source file for the ids a
project names, and reports each citation of a document that does not exist or
is no longer in force:

```bash
spec-guard cites
```

```text
spec-guard cites ADR-{n} (10 documents matching docs/adr/{n}-*.md); RFC-{n} (2 documents matching docs/rfcs/rfc-{n}.md)

⚠ crates/ledger/src/journal.rs:1 cites ADR-0007, which is superseded - cite ADR-0009 instead  stale-citation
    hint: docs/adr/0007-async-journal.md says "superseded by ADR-0009"
✖ crates/ledger/src/lib.rs:28 cites ADR-0011, which no document defines  ghost-citation
    hint: no document matching docs/adr/{n}-*.md has the number 11; the nearest is ADR-0010

3 citations in 2 files · 1 ghost · 1 stale · 22ms
✖ 1 citation names a document that does not exist
```

The families of documents are named in the configuration, one entry each - an
id with `{n}` for the number, and a path glob naming the documents with `{n}`
in the file name:

```json
{
  "cites": [
    { "id": "ADR-{n}", "files": "docs/adr/{n}-*.md" },
    { "id": "RFC-{n}", "files": "docs/rfcs/rfc-{n}.md" }
  ]
}
```

A record named by its file or by a heading, as dev-method names decision
records, is cited by its name, `[[use-postgres]]` or
`[[2026-12-13-one-grammar]]`. Such a family has an id with `{slug}` for the
name, and either `files`, whose file name is `{slug}` and one extension, or
`headings`, the files whose headings of `level` (2 when absent) are records:

```json
{
  "cites": [
    { "id": "[[{slug}]]", "files": "docs/records/{slug}.md" },
    { "id": "[[{slug}]]", "headings": "docs/rules/*.md", "level": 2 }
  ]
}
```

- **A name** is spec-core's: two words or more of `a-z` and `0-9` joined by
  single hyphens, a letter first, or a real day, a hyphen and one word or
  more. A name is compared exactly, and a dated record is cited by its whole
  name.
- **A file under a `{slug}` pattern names a record or is refused**, exit 2,
  with the file and what it reads as. One that reads as a number,
  `docs/rules/oauth2-login.md` as OAUTH-2, names itself where its front matter
  says `id: oauth2-login` and the number is foreign: its prefix is none of a
  known family's, ADR, RFC, KEP, PROPOSAL, DESIGN, PRD or SPEC, in any directory. One that takes a known
  family's number, `docs/adr/adr-0007.md` or `docs/records/adr-0007.md`, is a
  numbered document whatever its `id`, to move out of the pattern. A heading is a record where its whole text is a
  name, outside code; any other heading is none. Its status is its section's:
  the lines after it up to the next heading of any level.
- **One name is one document's** across every family that shares the id
  template. A name two documents hold, in one family or two, is an
  `ambiguous-citation` at every citation of it, an error: rename all but one.
  A document two families both reach, by patterns that overlap, is one.
- **Text in the citation's shape that is no name**, `[[Use-Postgres]]`,
  `[[x-y|label]]` or `[[ x-y ]]`, is a `malformed-citation`, an error, with
  its reason and the name it most likely meant. Text that attempts no name is
  prose: TOML's `[[package]]`, C++'s `[[deprecated("x")]]`, Lua's `--[[` and
  a shell's `[[ -n "$x" ]]` are not read.
- **No word before a name makes it another project's**: `[[x-y]]` is the
  project's own, after `re-read`, `//` or `#` too. One in a URL is a page's.
- **A template with no documents** in any family that shares it exits 2; an
  empty family beside another that holds documents is noted, so a project
  whose heading family is still empty runs.
- **The number is a number**: `ADR-7`, `ADR-007` and `docs/adr/0007-x.md` are
  one document. An id has a word boundary on each side, so `XADR-1` and
  `ADR-12a` are not citations, and one id on one line is one finding however
  often it is written there.
- **Without `cites`**, a directory of specs whose names begin with a number, and
  whose titles all begin with one id and that number (`# ADR-0007: ...` in
  `0007-x.md`), is read as a family. Anything less is not guessed at: the
  command exits 0 with a note saying to name the documents.
- **A spec pattern that matches no file** beside others that do is named on
  stderr, after the report, and `--json` carries it as `unmatchedSpecs`.
  Read off the specs, a family kept under that pattern is one the check no
  longer has: after `rfcs` was renamed, a comment citing an RFC nobody wrote
  passed. So without `cites` the line says no citation of a document under
  it was looked for, and `--strict` fails the check. Families `cites` names
  are found by their own globs and lose nothing: there the pattern is only
  named. `cites` takes no `--allow-empty`, since it refuses nothing.
- **Comment text only**, as the comment classifier reads it: an id in a string,
  a raw string or a YAML value is not a citation. Markdown is spec-graph's and
  is not read, nor are the spec files, the project's `exclude`, the default
  skips, and another git work tree below the root, which is named, and is
  `workTrees` in `--json`. Files in a language whose comments spec-guard does
  not know are counted by extension, and a file read in part - binary,
  unreadable, or a scan that lost its place - is named.
- **Another project's ids are not checked**: `spec-core's ADR-0005`,
  `spec-graph ADR-0017` or `its ADR-12` name a document in another repository,
  and are counted instead.
- **Stale** is `superseded`, `deprecated`, `rejected`, `archived` or `deferred`; a draft or
  proposal cited from the code implementing it is not, nor is dev-method's
  `pending`, nor a dated record, which has no status. The successor is read
  from the document's status line - `Superseded by ADR-0014`, or a link to a
  document of any family, `Superseded by [the record](../records/use-postgres.md)`
  or `[the rule](../rules/a.md#keep-it)` - and followed to the one in force,
  which the message says to cite: `cite [[use-postgres]] instead`. The first
  of them in the line is the successor. A link is followed under `{n}`
  families alone too: `Superseded by [the new one](0002-new.md)` names
  ADR-0002, which 0.36.0 did not. A link is read from the document's
  own directory, and `#keep-it` alone from its own file; one that starts with
  `/` is read from a root, and names no document.
- **A `{n}` family reads no date as a number**: `2026-12-13-x.md` under
  `docs/adr/{n}-*.md` is no document, and is no longer ADR-2026. Nor is a file
  whose front matter names it by its stem, where the stem or the title of a
  slug stem, read without that `id`, takes a foreign number as above, and a
  `{slug}` files family's pattern covers the file too; elsewhere an `id`, as Docusaurus writes
  one, changes nothing. Every other file is read as before, `sprint-12.md`
  and `20200925-x.md` included. A `{n}` family left with no file but dated
  ones and ones named by their `id` matches no document, and exits 2.
- **Comments only.** dev-method's own check that slugs resolve reads strings
  and configuration values too; `cites` reads comments, as it reads ids.

| Found | Exit |
| --- | --- |
| a ghost citation | 1 |
| an ambiguous citation: a name two documents hold | 1 |
| a malformed citation: text in a citation's shape that is no name | 1 |
| a stale citation | 0, as a warning; 1 under `--strict` |
| a file read in part | 0, and named; 1 under `--strict`, and every format then places it as an `unread-comments` finding, an error, with what to do |
| a check that looked for nothing or read no source file | 0; 1 under `--strict`, and every format then places it as a `nothing-read` finding, an error, with what to do |
| a spec pattern that matched no file beside others that did | 0, and named on stderr; 1 under `--strict` where the families are read off the specs: the line says so, and every format places an `unread-family` finding, an error, with what to do |
| a family whose files match no document, or an id template no family that shares it holds a document of | 2 |
| a file under a `{slug}` pattern that names no record | 2 |

The report's last line is `every citation names a document in force` only
when the check passed. One that failed ends on what failed it: a line each
for the ghosts, the ambiguous and the malformed citations, or else the line
for a check that read nothing or for a stale citation, and then,
under `--strict`, a line for the files read in part and a line for the
patterns that left a family unread. `--json` says which of the three that
are no citation it was, beside `"ok": false`: `nothingRead`,
`unreadComments` or `unreadFamily`.

`--json` (versioned by `schemaVersion`, 2), `--format sarif`, `--format github`
and `--format gitlab` carry the same findings. A name's findings add to
`--json`: `summary` counts `ambiguous` and `malformed`, an
`ambiguous-citation` lists in `documents` the places its name is, a
`malformed-citation` says in `why` what it holds that a name does not, and
a headings family's entry in `families` has `headings` and `level` where a
files family has `files`. Each is a field added, so `schemaVersion` stays 2
(ADR-0017, amended 2026-12-13); `spec-guard cites src lib/a.ts`
reads only those paths.
[ADR-0017](https://github.com/spec-family/spec-guard/blob/main/docs/adr/0017-citations-in-comments.md) has the design, and what is
out of scope: links to symbols, which need a parser the family does not ship.
