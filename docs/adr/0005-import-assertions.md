# ADR-0005: Import assertions

## Status

Accepted (0.3.0).

## Context

The string assertions spec-guard has today answer one question: how often does
this text appear. That catches retired symbols and stray secrets, and it is
honest about being a text search.

It cannot express the rule most architecture documents are actually about:

> The UI layer must not depend on the database layer.

You can approximate it - `@assert-absence target="src/ui" symbol="db/client"` -
and the approximation fails in both directions. It matches a mention in a
comment, and it misses `export * from '../db'`.

An external review put it as: roughly four fifths of architecture rules are
import rules, and import syntax is cheap enough to extract without a parser.
The first half is right. The second half is the part that needs care, because
the failure mode of "cheap enough" is a rule that passes while being violated,
and this project's stated position is that a silently passing assertion is worse
than none.

## What a naive version gets wrong

A regular expression over raw source misreads all of these:

```js
// import { Client } from '../db';        <- a comment
const doc = "import { Client } from '../db'";   // <- a string
import type { Client } from '../db';     // <- erased at compile time
export * from '../db';                   // <- a dependency, but not an "import"
const { Client } = await import(path);   // <- unknowable statically
```

The first two produce false positives, the last three false negatives. A rule
that is right most of the time is precisely the thing that stops people
checking by hand.

## Feasibility: measured, and then re-measured

The first version of this ADR quoted numbers from a throwaway prototype. Those
numbers were wrong, and the corrections are worth keeping because they changed
one of the arguments.

The real analyser - a state machine over code, comments, strings, templates with
`${}` nesting and regular expressions, emitting a token stream that the extractor
reads - was run over `node_modules`: 6,975 files, 49.3 MB of real third-party
JavaScript and TypeScript, including bundled and minified output.
`scripts/scan-corpus.mjs` reproduces it.

| | prototype | real analyser |
| --- | --- | --- |
| references found | 7,823 | **17,492** |
| dynamic sites | 1,900 | **198** |
| unanalysable | 5 (0.072%) | **6 (0.086%)** |
| throughput | 6.2 MB/s | **16.9 MB/s** |

The prototype was wrong in both directions: it missed more than half the
references, and over-counted dynamic sites by a factor of ten. It masked string
contents before extracting, which destroyed the very specifiers it was looking
for.

References break down as 10,474 `import`, 3,890 `require`, 2,790 `export ...
from`, 338 static `import(...)`, of which 1,265 are type-only.

### What the corpus found that reasoning did not

**An infinite loop.** `@` and `#` were treated as identifier starts but not as
identifier parts, so a decorator (`@Injectable()`) produced a zero-length token
and the scanner never advanced. The corpus run died of heap exhaustion; on a
user's machine it would have been a hang. No amount of unit testing against
hand-written samples was going to surface that - it needed real code with
decorators in it.

**JSX.** Every JSX closing tag is `</`, and `<` was in the set of tokens after
which `/` starts a regular expression. The scanner therefore read `</div>...` as
a regex and lost the rest of the file. Removing `<` from that set cut
unanalysable files from 8 to 6 and nearly doubled throughput, because the
scanner had been consuming enormous phantom regular expressions. The trade is
that `a < /re/.test(b)` is now misread instead, which is a shape that does not
occur in practice.

**JSX again, in 0.9.1.** A run over a real monorepo found the other half. A
self-closing element whose last attribute is an expression, `<App x={y} />`, puts
`}` before `/>`. `}` stays in the set, because a regular expression can open a
statement after a block. So the file was lost at that line, reported as
unanalysable, and every import after it went uncounted.

The obvious fix, that `/` followed by `>` never starts a regular expression, is
wrong: `/>/` is one. Tried on `html.replace(/>/g, '&gt;')`, `tag.split(/>\s*/)`
and `/>=/`, it lost all three, which the old rule read correctly. Only `}`
followed by `/>` is now read as division. The new trade is a statement that
opens with a regular expression beginning `>` straight after a block.

**JSX text, in 0.9.2.** The same run found apostrophes. In `<span>Don't
click</span>`, the `'` opened a string that never closed on its line, and the
file was lost.

Tracking JSX text, from a tag's `>` to the next `<`, was considered and turned
down. It would have to tell a closing `>` from a TypeScript cast `<Type>value` and
from a generic arrow `<T extends Base>(item: T) => ...`. Getting that wrong
would treat real code as text and skip it silently, which is worse than a file
reported as unanalysable.

The narrower rule rests on valid code:
- **a string must close on its line** (a line continuation is escaped and read
  as part of the string);
- **a quote directly after a keyword closes on its line too**, as in minified
  `return'x'` or `from'./x'`.

So a quote straight after a letter or digit whose string does not close on its
line is text, and the scan steps over that one character. That covers
contractions, plural possessives such as `users'`, and `5"`.

A quote after a space or punctuation still loses the scan, as do `'Til then`
and `/*` inside JSX text. `/*` has a worse case, found while checking this and
not fixed here: when a real `*/` follows later in the file, the code in between
is skipped without any note. Nothing that knows no JSX can tell that `/*` from
a real comment — but the comment lexer, which has the same problem for text
rules, takes a narrower rule that costs nothing: a `/*` directly after a `>`
opens no comment there (ADR-0006, 0.11.0). This tokenizer could take it too,
and has not been measured for it.

**Where the tables live, since 0.11.0.** `REGEX_AFTER_WORD` and
`REGEX_AFTER_PUNCT`, and everything decided above about `<`, `}` and `/>`,
moved to `src/comments.ts`, which since 0.11.0 has to answer the same question
about `/` for text rules. This tokenizer imports them back. Two copies of a
heuristic are two answers to one question, and the two scanners reading a file
differently is exactly the kind of gap ADR-0006 closed between the ripgrep and
JavaScript engines.

The six files that remain unanalysable are five JSX files and one TypeScript
file in rxjs. They are **detected**, which is the property that matters: the
analyser declines to answer for them rather than reporting them as clean.

### What this does to the design

The 0.086% residue is acceptable only because it is self-reported.

The dynamic-import argument changes, though. At 1,900 sites the case was
"a fifth of module references cannot be resolved, so this is central". The real
figure is 198 against 17,492 - about **1.1%**. That is not common. It is still
load-bearing: a layering rule can be defeated by a single `await import(path)`,
and a rule that silently ignores it gives false confidence about exactly the
kind of dependency someone took the trouble to hide. Rare and consequential
argues for reporting it, not for ignoring it - but the honest reason is
consequence, not frequency.

## Proposal

Two directives, mirroring the existing pair:

```md
<!-- @assert-import-absence target="src/ui" module="src/db" reason="ADR-0004: the UI talks to services, not storage" -->
<!-- @assert-import-count target="src" module="axios" max="1" -->
```

| Attribute | Meaning |
| --- | --- |
| `target` | which files to analyse (as today) |
| `module` | which dependency, matched with `exclude`'s gitignore-style rules |
| `exclude` | files to leave out (as today) |
| `types` | `include` (default) or `ignore` - see Q1 |
| `reason` | as today |
| `expected` / `min` / `max` | on `@assert-import-count` only |

### Q1. Does `import type` count?

**Yes by default; `types="ignore"` opts out.**

These are two different questions and both are legitimate:

- *Coupling*: `import type { User } from '../db'` means the UI knows the
  database's shape, and a change there breaks it. That is a dependency.
- *Runtime*: the import is erased. For a rule about bundles or load-time cycles
  it genuinely does not exist.

The default goes to counting because of which mistake is recoverable. If the
default ignored type imports, `@assert-import-absence target="src/ui" module="src/db"`
would pass while every file in `src/ui` imported `src/db`'s types - a silent
pass on the exact rule the user wrote. The opposite mistake is a visible
failure with an obvious remedy.

Classification is at the statement level: `import type ... from` is type-only;
`import { type A, value } from` is a value import. Inline type specifiers are
not tracked individually - that distinction needs a real parser, and pretending
otherwise would be the same error this ADR exists to avoid.

### Q2. Do re-exports count?

**Yes, always, at the same weight as an import.**

```js
export * from '../db';
export { Client } from '../db';
```

Both make the re-exporting module depend on `../db` at runtime. They also
deserve *more* attention than a plain import, not less: a barrel file
re-exporting across a boundary is the usual way a layering rule gets violated
without anyone noticing. `export type { ... } from` is type-only and follows
the `types` setting.

### Q3. Does `require()` count?

**Yes, when the argument is a single string literal.**

`require('../db')` is a dependency; which module system expressed it is not
architecturally interesting. The syntax is unambiguous with a literal argument,
so there is nothing to guess.

Boundaries: only a call in expression position, not a property access
(`foo.require(x)` is ignored), and only a literal argument. `require(name)`
falls into Q4.

### Q4. What happens when static analysis cannot answer?

This is the part that decides whether the feature is trustworthy.

Three things can leave an answer incomplete:

| Situation | Example |
| --- | --- |
| dynamic specifier | `await import(path)`, `require(name)` |
| lost sync | the 0.072% - unterminated template or regex |
| unreadable | permissions, or a file that is not JavaScript or TypeScript |

Each analysed file therefore produces **notes** alongside its specifiers, and
notes are scoped: only those inside the assertion's own target scope are
reported, because only those could change its answer. A dynamic import in an
unrelated directory is not this assertion's problem.

Default behaviour is to report, not to hide and not to fail:

```text
✔ docs/adr/0004.md:12  @assert-import-absence "src/db" (0 imports) in src/ui
  ⚠ 2 sites could not be resolved statically
      src/ui/lazy.ts:8   await import(componentPath)
      src/ui/plugin.ts:3 require(pluginName)
```

The count is still reported, because it is still true of everything that could
be seen. The warning is what stops it being mistaken for a complete answer.

Until 0.9.2 the human report printed it under a passing assertion only with
`--verbose`, while the comment note beside it printed by default. A green run is
the one nobody passes `--verbose` to, so a passing assertion's warnings now
print either way.

`--strict` promotes those warnings to failures. That is the same meaning the
flag already has for missing target paths, generalised to its natural form:
*anything spec-guard could not fully verify is a failure*.

A file in scope that is not JavaScript or TypeScript is skipped, and the result
reports how many files were analysed out of how many were in scope - so a rule
pointed at a Python tree says "analysed 0 of 240 files" rather than "0 imports,
passed".

*Amended 2026-11-02.* **A file that can hold no import is not skipped.** A rule
over `src` in a project with its translations in `src/messages/zh-TW.json` read
"analysed 16 of 17 files; 1 is in a language whose imports spec-guard cannot
read (.json)", and each rule over that tree said it again. Measured on 0.30.0,
one rule over one tree of each kind: `.css`, `.gif`, `.html`, `.md`, `.png`,
`.svg`, `.vue`, `.woff2`, `.yaml` and a file named `LICENSE` were all counted
so. A skip is what a reader would have seen and spec-guard did not
([ADR-0007](0007-search-scope.md)), and no reader finds an import in a font.
So neither count holds such a file, and no warning names it:

- **By its extension, text that names no module in any dialect**: JSON in its
  five spellings, `.csv`, `.tsv`, `.txt` and `.svg`, read without its bytes.
  YAML, XML, Markdown and CSS stay reported: `!include`, XInclude, an MDX
  import and `@import` are forms that take in another file.
- **By its bytes, whatever is binary**: a NUL anywhere, which is what binary
  means to both engines, so no list of image and font extensions has to keep
  up. Those bytes are read once a run, through the one door every read goes
  through, and a file that cannot be read stays reported: it is not known to
  hold none.
- **A directory of nothing else still fails**, as a directory of YAML does: a
  dependency claim about it is a claim about nothing, and the message says so.
- **What goes unsaid.** `package.json`, `tsconfig.json` and an import map do
  name dependencies. They are what a `<ProjectReference>` is to a C# rule, a
  reference that is no import in any file, and a text rule holds them.

*Amended again 2026-11-02.* **`--strict` fails a file in scope whose imports
spec-guard cannot read.** This ADR has `--strict` promote the warnings above to
failures, "anything spec-guard could not fully verify is a failure", and the
README says the same, but the code failed only a reference it could not
resolve: under `--strict` a rule over a Razor page that holds
`@using Shop.Db` passed, exit 0, saying only that it had read 1 of 2 files
(measured on 0.30.0). That is the false green `--strict` is for. Now:

- **An import or layer rule fails** where a file in its scope may hold an
  import no reader here reads, beside files that were read, and says how many
  and how to mend it: leave them out with `exclude`, the one scope attribute
  these rules take.
- **A cycle rule fails nothing for a file outside its graph.** It claims
  nothing of one: Go, Rust and C# have no cycle between files to find
  ([ADR-0011](0011-layers-and-cycles.md)), and what it did not place it says,
  as before.
- **A rule that read nothing** fails as verifying nothing, or passes where
  `allow-empty` says that is expected, as before: `--strict` adds nothing to
  either.
- It comes after the amendment above, so a file that can hold no import, a
  JSON file or an image, fails nothing.

An exit code that can change for a tree that passed is a minor release
(spec-core's ADR-0009).

### How specifiers are matched

Relative specifiers are resolved by **path arithmetic only** - no filesystem
access, no extension guessing, no index resolution:

```
src/ui/panel.ts  +  ../db/client.js   ->  src/db/client.js
src/ui/panel.ts  +  ./widget          ->  src/ui/widget
anything         +  react             ->  react        (bare, unchanged)
anything         +  node:fs           ->  node:fs      (unchanged)
```

Matching then uses the same matcher `exclude` uses, so `module="src/db"` covers
`src/db`, `src/db/client` and `src/db/client.js` without the author thinking
about extensions.

**Explicitly not supported**, and documented as such: tsconfig `paths` aliases,
package `exports` maps, and `index` file resolution. An alias like `@app/db`
stays literal, so the rule is written `module="@app/db"`. Guessing at a
resolution algorithm is how a tool starts being confidently wrong.

## What this is not

- Not a resolver, not a type checker, not a linter.
- Not multi-language. JavaScript and TypeScript only, and files with other
  extensions are reported as skipped rather than treated as clean.
  **Superseded in 0.5.0**, which added Python, Go, Rust and C# - not with four
  more tokenizers but by masking the source with the comment lexer and reading
  statements off what is left. The reasoning, and the four things a real parser
  would see that this does not, are in [ADR-0008](0008-polyglot-imports.md).
  Files in a language still not covered remain reported rather than treated as
  clean, and an assertion where *none* of the files can be read now fails
  instead of passing on an empty analysis.
- Not a replacement for the string assertions; a different question.

## Risks

**The scanner is the whole thing.** If it desynchronises without noticing, every
assertion built on it is quietly wrong. Mitigation: the end-state check that
produced the 0.072% figure, plus a corpus test that scans a fixture set
including the shapes that broke the prototype - nested template literals,
regex-versus-division, JSX.

**Cost.** The prototype ran at 6.2 MB/s, so a 5 MB tree costs around 800ms. That
is slower than any search spec-guard does today, and unlike a search it cannot
be handed to ripgrep. Per-run caching of each file's analysis is required, and
the figure needs measuring properly before this ships as a per-push check.

**Scope creep.** "Which module does this import" is one question. "Is this a
cycle", "does this respect the layer order", "is this dependency unused" are
adjacent and tempting, and each one needs a graph rather than a per-file answer.
This proposal deliberately stops at the per-file question.

## Alternatives rejected

**A real parser.** Correct, and it means a dependency the size of the tool
itself, per language. The whole premise here is a binary with no runtime
dependencies.

**Regular expressions over raw source.** Cheap, roughly 90% right, and wrong in
the direction that produces false confidence.

**Only counting `import` statements.** Would have missed re-exports, which is
where the interesting violations hide.

## Naming

`@assert-import-absence` and `@assert-import-count`, not `@assert-no-import`.

The shorter form reads better in isolation, but the grammar of this syntax is
`@assert-<subject>-<claim>`, and keeping it means a future positive assertion is
already named: `@assert-import-present`. A syntax this small pays for
consistency more than it pays for a nicer verb.

## Amended 2026-11-12: what a rule could not follow by path is said

An alias stayed literal, as above, and the rule written for the path passed
over it: round 29's evaluation put `import { client } from '@/db/client'`
under tsconfig `paths` beneath `module="src/db/**"`, and the rule reported 0
matches under `--strict`, as `@assert-layers` did with the import reversed.
The cycle graph already called such a specifier unresolved, since `@/`,
`~/`, `#` and a leading `/` cannot name a package (`src/graph.ts`); the
import and layer rules now read it the same way. A reference written so that
matches none of a rule's patterns, or reaches none of its layers, is said
beside the rule with its file and line, and the hint names the alias as it
is written.

The second blind spot is the same mistake in the other direction: a pattern
written as a path into the tree, held to files whose language names a module
by something else. A Python package is named from its import root, which a
src layout's `src/` is not part of (`from shop.infra.db import x` under
`src/shop/infra`); a Go package by its module path
(`github.com/acme/shop/internal/infra`); a Rust module from `crate::`; a C#
namespace. `module="src/shop/infra/**"` matched none of them. A pattern is
said for a language when every one of these holds, so that one written right
is left alone: it starts at a folder, the language's files in scope make
imports that name a module from somewhere, none of those starts at the
folder, the pattern matched none of the language's references, and the path
it starts with holds code of the language, looked for three folders down. A
Python folder holding `__init__.py` is a package whose path is its module's
name, and is left alone too. `@assert-layers` leaves C# to its own check
(ADR-0011), which fails a layer no using can reach.

Both are warnings: on the directive in every format, as a warning
notification in SARIF, and as `blindSpots` in JSON. Neither fails a rule,
`--strict` included, while spec-core's ADR-0009 holds the format freeze,
which lets a release add a finding and not a failure; the release after it
makes both fail `--strict`. Resolving an alias through tsconfig `paths`, and
naming a module per language from `__init__.py` chains, `go.mod` and the
crate, are the larger answer, and still not made: each is a resolution
algorithm, and this one only says where the rule did not look.

## Amended 2026-11-12: what only a type checker reads

Q1 made `import type` the one erased import, and `types="ignore"` asks the
question without it. Round 29's evaluation found two more that it still
counted. A TypeScript import type, `type T = import('./a').X` or
`typeof import('./a')`, was read as `import()`, a load, so a cycle the
compiler erases stayed in the count under `types="ignore"`. And Python's
`if TYPE_CHECKING:` block, whose imports a type checker reads and Python never
runs, was counted as runtime: `types` did nothing in Python at all.

In a TypeScript file, `import('x')` is now type-only where `typeof` stands
before it, or where a member is read off it, `import('x').User`, which on the
promise a load returns names nothing; `.then`, `.catch` and `.finally` are the
promise's, and a load. In JavaScript `import()` stays a load: a type there is
in a JSDoc comment, which is not read. In Python an import is type-only in the
block of an `if TYPE_CHECKING:` or `if <module>.TYPE_CHECKING:` at the head of
a line, and after its colon on the same line; a line no deeper than the `if`
ends the block, an `else:` among them, and `if not TYPE_CHECKING:` opens none.
The default counts them as before, since a type-only dependency is still a
coupling.

## Amended 2026-12-05: a blind spot fails `--strict`

The format freeze ended with round 29, and with it the reason the two blind
spots above failed nothing. Round 30 makes each fail its rule under
`--strict`, and only there: a path alias that reaches no pattern or layer of
the rule, and a pattern written as a path held to files whose language names
a module otherwise. A blind spot is a reference the rule could not check,
which is what an unresolved reference is, and `--strict` is where the family
fails what could not be verified (spec-core's ADR-0005). Failing every run
on one was weighed and not taken: a rule over a tree with one `@/` alias may
well be true, and a run without `--strict` asks for what was read, not for
everything that was meant.

The message gains `; 1 blind spot, named in the warnings, left imports
unchecked`, as it gains `; 2 references could not be resolved`; the warnings
and `blindSpots` in JSON stay as they were. A file in scope over 20 MiB, in a
language whose imports are read, fails `--strict` the same way, `; 1 file is
larger than 20 MiB, so its imports were not read: leave it out with
exclude` (ADR-0007, amended 2026-12-05); a cycle rule fails on one its graph
would hold. One in a language that holds no import, a large `.csv` beside
the code, is no gap here, as a translation file is none.

## Amended 2026-12-06: a package's manifest holds no import

An import rule over a package's folder holds the package's own files, and
under `--strict` its manifest failed the rule as a file whose imports were
not read: `lakefile.toml` and `lean-toolchain` beside a Lean library, and on
every release before this one `Cargo.toml`, `Cargo.lock` and
`rust-toolchain` beside a crate's `src/`. A reader finds no import in any of
them, so the false red had one fix, an `exclude` for each package, which a
reader of the rule would take for a gap. They join the files that can hold
no import, on the amendment of 2026-11-02's terms: a closed list of formats
that take in no other file.

- **By extension, `.toml`.** TOML has no form that takes in another file.
  `pyproject.toml`, `Cargo.toml`, `lakefile.toml` and `rust-toolchain.toml`
  are each one.
- **By the whole name, as the package manager names it**: `Cargo.lock`,
  `rust-toolchain`, `lean-toolchain`, `go.mod`, `go.sum`, `go.work`,
  `go.work.sum`, `Pipfile`, `poetry.lock`, `uv.lock` and `yarn.lock`, the
  manifest, lock and toolchain files of the languages whose imports are read
  that the extension does not name. A file named otherwise, `my-Cargo.lock`,
  stays reported.
- **Unchanged.** YAML, XML, Markdown and CSS stay reported, for the include
  forms above; an MSBuild project's `<Import>` is one. A manifest names
  dependencies, as `package.json` does, and a text rule holds it.
- **What the list is about: a file taken into another.** A manifest does
  declare packages, a Cargo `path =` dependency, a lake `require`, a go.mod
  `replace`, and none of them is an import a rule could miss. The code uses
  such a package through its own imports, a Rust `use`, a Lean `import`, a Go
  `import`, in files of a language whose imports are read, and a rule holds
  those. So leaving the manifest out of the count adds nothing unseen, and a
  source file of a language not read beside it, `src/shim.c` in a crate,
  still fails `--strict`.

<!-- @assert-count target="src/imports.ts" symbol="const MANIFEST_NAMES" expected="1" reason="a manifest, lock or toolchain file is known by its whole name" -->
<!-- @assert-present file="tests/manifests.test.ts" reason="a package's manifest under --strict" -->

## Amended 2026-12-23: the tokenizer ends a line where the comment lexer does

The JavaScript and TypeScript tokenizer ended a comment, a string and a
regular expression at an LF of its own. The import after a lone CR, U+2028 or
U+2029 in a comment was never read, so an import rule passed over it; and a
string continued over a CRLF lost the tokenizer its place, with every import
after it. It asks the sets of the comment lexer now (ADR-0006, amended
2026-12-23), and takes its line numbers from `lineStarts`, the table every
other reader uses.

- **A string or a template continued over a line counts that line.** Every
  import after one was reported one line short for each, with plain LFs too.
- **The value of a continued string holds neither the backslash nor the line
  end**, as the language has it, so `import "../d\` with `b/client"` on the
  next line names `../db/client`.
- **A lone CR ends a numbered line.** U+2028 and U+2029 end a comment and no
  numbered line, as in every report (ADR-0007).
- **In C#**, a directive after U+0085 starts a line, and the apostrophe of
  `#region it's` hides no `using` below it.

The other languages read here have one compiler's line ends each, and a test
holds them to one reading, so the literals their readers take are the ones that
compiler reads.
