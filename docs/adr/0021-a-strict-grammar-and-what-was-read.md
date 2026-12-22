# ADR-0021: A strict grammar, and what was read

## Status

Accepted (2026-12-05).

## Context

A gate downstream of spec-guard acts on its verdict: a merge is allowed, a
claim is marked as held. It needs two things the report did not give it: that
each rule was read as its author wrote it, and which rules were read at all.
Short of those, it writes a second parser for the same comments, and two
parsers of one grammar drift.

The grammar is lenient on purpose (ADR-0002): a rule written by hand in a
prose document should not fail on a stray character. Each leniency is also a
place where a rule can be read otherwise than it was written:

- Text that is no attribute is skipped. `target="src", symbol="X"` reads as
  if the comma were not there, and a lone `"x"` is gone.
- An attribute written twice keeps its last value, and nothing says so.
- An unquoted value ends at the first space, and a bare `name` is
  `name="true"`.
- `\"`, `\'` and `\\` are undone in a value, and every other backslash is
  kept (0.10.2).
- `@Assert-Count` is `@assert-count`, and an attribute's name is read in any
  case.
- `<!-- @assert-...` with no `-->` after it is no directive, and nothing says
  so. Nor is another tool's `<!-- @spec-...`.

`regex` and `ignore-case` are leniencies of another kind: written on purpose,
each makes a rule match more than its literal text, which is what a gate
reviewing a rule reads it for.

## Decision

### A strict grammar, opt-in

`"grammar": "strict"` in the configuration, or
`{ "mode": "strict", "allow": ["regex", "ignore-case"] }`, and `--strict-grammar`
on the command line, which turns strict on and keeps a strict configuration's
`allow`. The default is `"lenient"`, the grammar as it was, unchanged.

The strict grammar is an allowlist, not a list of refusals. A directive is
exactly `<!--`, optional space, `@`, a kind in lowercase, then each attribute
after a space as `name="value"`, the name in lowercase and written once, then
optional space and `-->`. Whatever else is written is refused, as an invalid
directive, exit 1, in the words of what it is: a kind or name not in
lowercase, a value quoted otherwise or not at all, an attribute written twice,
text between attributes, space around `=`, a backslash read as an escape, a
comment never closed.

A value has one quoting and no escape, so each is read one way:

- **Double quotes, or single for a value that holds a `"`.** The value runs to
  the next quote of its kind, newlines among it. `symbol='"dependencies"'` is
  the one spelling of that value; `symbol='x'` is refused, `x` holding no `"`.
  A value with both quotes in it has no strict spelling.
- **A backslash is the character it is**, `\b` and `\t` included, except
  before a backslash, a quote or the value's end, where the lenient grammar
  reads it as an escape, and those are refused. So no value ends in a
  backslash, and a value strict accepts reads the same under the lenient
  grammar.
An invalid directive and not a warning, since a rule that is not read as
written is not checked. Which names a kind takes is the lenient grammar's
question too, and it answers it in its own words.

`regex` and `ignore-case` are refused unless `allow` names them, so a gate can
require that a project declare the two widenings it allows. `allow` beside
`"lenient"` is a configuration error: it would allow what is never refused, and
say a project reads its rules more strictly than it does.

A comment that opens `<!-- @assert-` or `<!-- @spec-` and is never closed is
refused: by the end of the document, or by another comment opening first, where
a later `-->` would have closed both as one. For `@spec-` only that shape is
read: its names and attributes are its own tool's.

A directive in code is documentation, under either grammar, and refused nothing.

### What was read: `directives`

The report's JSON has `directives`, one entry for each directive-shaped
comment `<!-- @assert...` of every spec read, in file and document order, run
or not, under either grammar:

```json
{ "spec": { "file": "docs/adr/0006.md", "line": 466, "column": 1 },
  "kind": "assert-count",
  "attributes": [{ "name": "target", "value": "src/comments.ts", "quoting": "double" }],
  "outcome": "passed" }
```

- **`attributes`**, in written order, a repeated one each time, the name
  lowercased and the value unescaped as it is read, `quoting` `double`,
  `single`, `unquoted` or `bare`. Enough for a gate to apply a policy of its
  own with no parser.
- **`outcome`** is read from the lists the report already has, so it cannot
  say otherwise than they do. `invalid` where `errors` has an entry at the
  directive, with that entry's message as `reason`. `not-run` where no grammar
  reads it: `inside fenced code` and the rest of `maskedDirectives`, or
  `never closed`. `not-run` where its document is not in force, `inactive
  document (status: superseded)`, as `inactiveSpecs` names it. `passed` or
  `failed` as its entry in `results`. `not-run` for one left out of the run:
  `not selected`, or `--fail-fast` having stopped the run first.
- **An unknown kind** `@assert-...` is `invalid`, since `errors` has it. The
  design had it `not-run`; the five lists agreeing won.
- **Another tool's `@spec-...`** is its own, and only an error, under strict,
  says anything of it.

The report's JSON has `grammar` too, `{ "mode": "lenient" }` or
`{ "mode": "strict", "allow": [...] }`: a gate that requires strict reads it
there rather than trust a configuration it cannot see.

Both are written in every report, lenient included, and are fields added:
`schemaVersion` stays 1, and a reader tells a release that writes them by the
keys being there. `query`, the MCP server and SARIF are unchanged.

### One parse, either grammar

The parser keeps each directive-shaped comment as written, with what the strict
grammar refuses in it, whatever the grammar. Where strict reads a directive, its
values are the lenient grammar's, since no escape is left in them to undo. The grammar is applied where the
run knows it, and refuses before a directive resolves, so a document in a
watch session or the MCP server is parsed once, and its memo, keyed by bytes
and paths, serves either grammar.

## Consequences

- With strict on, a project's rules have one reading, and a gate reads
  `directives` rather than the Markdown.
- The lenient default is unchanged: no run turns red without opting in. An
  entry under Added, not Breaking.
- This repository reads its specs by the strict grammar, with `allow:
  ["regex"]`. A first draft refused every backslash and every single quote,
  which left six of its rules with no spelling: four that count a quoted
  string and two regular expressions with `\b`. Refusing only the backslash
  that is an escape, and taking single quotes for a value that holds a `"`,
  spells all six as they were written; one rule that wrote `\\t` for the
  two characters `\t` now writes `\t`.
- A value holding both `"` and `'`, or a backslash before a quote, has no
  strict spelling. An escape would give it one, and every escape is a second
  reading of a value; none of this repository's rules needs one.

<!-- @assert-count target="src/parser.ts" symbol="export function strictProblem(" expected="1" reason="the strict grammar is one function, an allowlist" -->
<!-- @assert-count target="src/grammar.ts" symbol="export function directiveRecords(" expected="1" reason="what became of each directive is read from the report's lists" -->
<!-- @assert-present file="tests/grammar.test.ts" reason="each refusal, each allowed form, and the five lists agreeing" -->

## Amended 2026-12-22: a comment left open is refused, under either grammar

The context above lists as a leniency that a directive with no `-->` after it
"is no directive, and nothing says so". It hid more than that one rule. A
comment runs to the first `-->` after it, whoever's that is, so one left open
took in every comment up to there, and the rules among them never ran. The run
passed, or, where a rule was the one left open, it mostly failed for an
attribute nobody wrote: `Unknown attribute "assert-absence"`, out of the text of
the next rule. [ADR-0002](0002-directive-format.md) had settled what to do with
one on 2026-09-30: a malformed directive fails the run, because a spec tool
whose typos silently assert nothing is worse than no spec tool.

So from 0.38.0 every `<!-- @assert` of a document has one answer, and either
grammar gives the same: it is read; or it is refused; or it is inside a
comment that is refused; or it is quoted in one that is read; or it is
escaped; or it is in code. One walk over the openings gives them
(`src/directives.ts`), and has no other branch.

- **A rule never closed is refused**, and its error counts the rules after it,
  which are inside it. A comment of any other kind that never closes is
  refused where a rule is inside it.
- **A rule that closes only after another comment has opened in it is
  refused**, whatever that comment is. One of another kind is refused where a
  rule has opened in it, and is its own tool's otherwise, whose text may say
  what it likes.
- **The error is at the comment left open**, which is where the fix is. It is
  the one error for all it took in, and stands in place of those its text
  would have, which is not its own. It has no "Under the strict grammar," before
  it. Its hint says before which line to close it, or to close a quote, where
  one may be what was left open.
- **A rule inside a refused comment has a record in `directives`**,
  `not-run`, with the reason `inside the comment at line N`. The reason
  `never closed` is left to an escaped one.

Two readings had to be decided for that, and hold under either grammar.

**A quoted opening is text only in a comment that reads clean.**
`reason="replaces <!-- @assert-count"` is a value like another. But a quote
left open has the next rule's opening in it too, until that rule's first quote
closes it. So a value hides an opening where its comment closes, holds
attributes and nothing else, each after a space, and the opening is on the
line of the value's opening quote. A quote left open leaves a stray character
somewhere, or closes on a later line, and in a comment that never closes no
quote is trusted at all.

What is left is a decision too, of 2026-12-22: two slips on one line, which
read as a comment that quotes an example, character for character.
`<!-- @assert-absence symbol="a <!-- @assert-absence symbol=" target="src" -->`
runs as one rule, and
`<!-- @todo x="b <!-- @assert-absence symbol=a target=src" -->` as none, with
no word of either. No grammar can tell them from what they look like, and
refusing every quoted opening would refuse the rules that mean one. Neither
happens where each directive starts its own line, since a value hides only an
opening after its quote on the same line. The reference says so, and two tests
hold it.

**An escaped opening is an example in prose.** `\<!-- @assert-count`, an odd
number of backslashes before it and no comment around it, opens nothing in a
renderer. It took in the text to the next `-->`; now it takes in nothing, and
the strict grammar alone refuses it, as never closed. One with its own `-->`
runs, as it has in every release. One in which another comment opens before
the `-->` is refused as any other is where a run read it as a rule without an
error, since passing over it would lose a check in silence. In a comment a
backslash is a character like another, so an example there is refused.

Three smaller readings came with the walk. An opening is what the source
holds, so `` \<!-- `x` @assert-count ``, which only blanking its code span
made one, is none: `` \<!-- `x` @assert-absence symbol="a" target="src" --> ``
ran as a rule, and is text now, with no word of it. One with any part in code is in code, where ADR-0002 went
by its `<!--`. And a comment that closes straight after its kind,
`<!-- @todo-->`, ends there, and not at the next comment's end.

This is an exception to "no run turns red without opting in", and to the
lenient grammar being "the grammar as it was, unchanged": each comment refused
that made no error before is one that lost a rule in silence, or cannot be told
from one that did. The second sort lost nothing, and is the price:

- a rule whose clean value quotes an opening beside a stray character, such as
  a comma between attributes, or the `>` of a block quote's second line, or on
  a later line than the value's quote;
- a rule with an empty comment inside it, `<!-- -->`, `<!-->` or `<!--->`;
- a comment of another kind that names `<!-- @assert` in its prose outside a
  clean value, or in any value where it never closes;
- an escaped rule never closed that quotes an opening in a value, where the
  error is at the quoted one, and an example with a backslash inside a plain
  comment that never closes.

Runs that turn green are those whose escaped example took in something that
made an error, and under the strict grammar a `<!-- @spec-...` that quotes an
opening in a clean value or closes straight after its kind. None of these
shapes is in the 278 Markdown files that the six spec-* repositories tracked on
their `main` branches on 2026-12-22, whose directives read as they did.

`schemaVersion` stays 2, which 0.36.0 moved it to for the `formatVersion` it
dropped, not for this record's fields (ADR-0012, amended 2026-12-06): no field
is added or removed here. `query` and `impact` say that a *comment* could not
be read, since a `<!-- @todo` is no directive.

<!-- @assert-count target="src/directives.ts" symbol="export function* readAttributes(" expected="1" reason="what a rule is given, what its record shows and which openings a value hides are read by one reader" -->
<!-- @assert-present file="tests/directives.test.ts,tests/comment-documents.ts" reason="each shape by name, and every pair of them against a second reader" -->
